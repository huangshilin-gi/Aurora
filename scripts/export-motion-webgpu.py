"""Build-time only: export smaller VDA graphs; browsers never need Python.

Requires the existing setup:motion checkpoint plus onnx/onnxconverter-common.
The high preset mirrors the user's browser-ready export without modifying it.
"""
import argparse
import gc
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNTIME = ROOT / '.motion-runtime'
OUTPUT = ROOT / 'public/models/video-depth-anything/v1'
UPSTREAM = 'https://huggingface.co/runes/video-depth-anything-small-webgpu/resolve/main/'
HIGH_FILES = {
    'encoder': ('vda_vits_encoder_518x910_fp16.onnx', '9e05204252f8cdd39e3151541ebded90aa07fe1026cb03d0996748f518e56512'),
    'head': ('vda_vits_head_T32_37x65_fp16.onnx', '8037ae4cb8f6b775599fae31badb4abd06ab4e5f9c26b86e70d21c7f1e3a4f7a'),
}
PRESETS = {'low': (224, 392, 8), 'medium': (336, 588, 16), 'high': (518, 910, 32)}


def compact_zero_addends(graph):
    """Legacy baddbmm exports a large zero bias; scalar broadcasting is equivalent."""
    import numpy as np
    import onnx
    from onnx import numpy_helper
    replaced = set()
    for node in graph.graph.node:
        if node.op_type != 'Constant':
            continue
        for attribute in node.attribute:
            if attribute.type != onnx.AttributeProto.TENSOR:
                continue
            value = numpy_helper.to_array(attribute.t)
            consumers = [other for other in graph.graph.node if any(name in other.input for name in node.output)]
            if value.nbytes > 100_000 and np.all(value == 0) and consumers and all(other.op_type == 'Add' for other in consumers):
                attribute.t.CopyFrom(numpy_helper.from_array(np.array(0, dtype=value.dtype)))
                replaced.update(node.output)
    retained = [item for item in graph.graph.value_info if item.name not in replaced]
    del graph.graph.value_info[:]
    graph.graph.value_info.extend(retained)
    return graph


def fix_cast_types(graph):
    # Explicit dtype casts in DINO's input path need to follow the converted graph.
    types = {item.name: item.type.tensor_type.elem_type for item in list(graph.graph.value_info) + list(graph.graph.input) + list(graph.graph.output)}
    for node in graph.graph.node:
        if node.op_type == 'Cast' and types.get(node.output[0]) in (1, 10):
            for attribute in node.attribute:
                if attribute.name == 'to' and attribute.i in (1, 10):
                    attribute.i = types[node.output[0]]
    return graph


def remove_noop_casts(graph):
    import onnx
    graph = onnx.shape_inference.infer_shapes(graph)
    types = {item.name: item.type.tensor_type.elem_type for item in list(graph.graph.value_info) + list(graph.graph.input)}
    replacements = {}
    retained = []
    for node in graph.graph.node:
        if node.op_type == 'Cast' and any(a.name == 'to' and a.i == types.get(node.input[0]) for a in node.attribute):
            replacements[node.output[0]] = node.input[0]
        else:
            retained.append(node)
    for node in retained:
        for index, name in enumerate(node.input):
            while name in replacements:
                name = replacements[name]
            node.input[index] = name
    del graph.graph.node[:]
    graph.graph.node.extend(retained)
    info = [item for item in graph.graph.value_info if item.name not in replacements]
    del graph.graph.value_info[:]
    graph.graph.value_info.extend(info)
    return graph


def download_high():
    folder = OUTPUT / 'high'
    folder.mkdir(parents=True, exist_ok=True)
    for part, (name, expected) in HIGH_FILES.items():
        destination = folder / f'{part}.onnx'
        if not destination.exists() or hashlib.sha256(destination.read_bytes()).hexdigest() != expected:
            print(f'Downloading verified high/{part}', flush=True)
            temporary = destination.with_suffix('.download')
            subprocess.run(['curl', '--fail', '--location', '--retry', '2', '--max-time', '180',
                            '--output', str(temporary), UPSTREAM + name], check=True)
            if hashlib.sha256(temporary.read_bytes()).hexdigest() != expected:
                temporary.unlink()
                raise ValueError(f'Upstream checksum mismatch: {name}')
            temporary.replace(destination)


def export_presets(presets):
    import onnx
    import torch
    from onnxconverter_common import float16

    sys.path.insert(0, str(RUNTIME / 'video-depth-anything'))
    from video_depth_anything.video_depth_stream import VideoDepthAnything

    torch.set_num_threads(2)
    model = VideoDepthAnything(encoder='vits', features=64, out_channels=[48, 96, 192, 384]).eval()
    model.load_state_dict(torch.load(RUNTIME / 'video_depth_anything_vits.pth', map_location='cpu', weights_only=True))

    class Encoder(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.encoder = model.pretrained

        def forward(self, pixels):
            return tuple(self.encoder.get_intermediate_layers(pixels, [2, 5, 8, 11], return_class_token=False))

    class Head(torch.nn.Module):
        def __init__(self, height, width, frames):
            super().__init__()
            self.head = model.head
            self.height, self.width, self.frames = height, width, frames

        def forward(self, feat1, feat2, feat3, feat4):
            features = [(x, None) for x in (feat1, feat2, feat3, feat4)]
            result = self.head(features, self.height // 14, self.width // 14, self.frames)[0]
            return torch.relu(result)

    def save(module, args, destination, inputs, outputs):
        temporary = destination.with_suffix('.fp32.onnx')
        with torch.no_grad():
            torch.onnx.export(module.eval(), args, str(temporary), input_names=inputs, output_names=outputs,
                              opset_version=17, dynamo=False, do_constant_folding=True)
        graph = remove_noop_casts(compact_zero_addends(onnx.load(temporary)))
        graph = float16.convert_float_to_float16(graph, keep_io_types=True, disable_shape_infer=False)
        graph = fix_cast_types(graph)
        onnx.checker.check_model(graph)
        onnx.save(graph, destination)
        temporary.unlink()
        del graph
        gc.collect()

    for name in presets:
        height, width, frames = PRESETS[name]
        folder = OUTPUT / name
        folder.mkdir(parents=True, exist_ok=True)
        print(f'Exporting {name}: {width}x{height}, T={frames}', flush=True)
        if not (folder / 'encoder.onnx').exists():
            save(Encoder(), (torch.zeros(1, 3, height, width),), folder / 'encoder.onnx', ['pixels'], ['feat1', 'feat2', 'feat3', 'feat4'])
        if not (folder / 'head.onnx').exists():
            tokens = height // 14 * (width // 14)
            save(Head(height, width, frames), tuple(torch.zeros(frames, tokens, 384) for _ in range(4)),
                 folder / 'head.onnx', ['feat1', 'feat2', 'feat3', 'feat4'], ['depth'])


def manifest():
    entries = {}
    for name, (height, width, frames) in PRESETS.items():
        entries[name] = {'height': height, 'width': width, 'frames': frames, 'files': {}}
        for part in ('encoder', 'head'):
            file = OUTPUT / name / f'{part}.onnx'
            if not file.exists():
                raise ValueError(f'Missing {file}')
            entries[name]['files'][part] = {'bytes': file.stat().st_size, 'sha256': hashlib.sha256(file.read_bytes()).hexdigest()}
    (OUTPUT / 'manifest.json').write_text(json.dumps({'version': 1, 'presets': entries}, indent=2) + '\n')
    shutil.copyfile(RUNTIME / 'video-depth-anything/LICENSE', OUTPUT / 'LICENSE')
    print('Browser models ready: ' + str(OUTPUT), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--presets', nargs='+', choices=['low', 'medium'], default=['low', 'medium'])
    parser.add_argument('--skip-download', action='store_true')
    args = parser.parse_args()
    if not args.skip_download:
        download_high()
    export_presets(args.presets)
    manifest()
