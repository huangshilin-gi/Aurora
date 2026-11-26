"""Causal video depth with learned temporal attention; no person mask or luminance fill."""
import pathlib
import sys
from contextlib import redirect_stdout
from runtime_assets import MODEL_SHA256, SOURCE_DIRECTORY, SOURCE_REVISION, verify_file


class VideoDepthEstimator:
    def __init__(self, model_path):
        import cv2
        import torch

        model_path = pathlib.Path(model_path)
        verify_file(model_path, MODEL_SHA256)
        source = model_path.parent / SOURCE_DIRECTORY
        marker = source / 'SOURCE_REVISION'
        if not marker.is_file() or marker.read_text().strip() != SOURCE_REVISION:
            raise ValueError('视频深度环境需要更新，请运行 npm run setup:motion。')
        sys.path.insert(0, str(source))
        # Upstream writes optional-accelerator diagnostics to stdout; reserve it for JSON events.
        with redirect_stdout(sys.stderr):
            from video_depth_anything.video_depth_stream import VideoDepthAnything

        torch.set_num_threads(2)
        cv2.setNumThreads(2)
        self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        self.model = VideoDepthAnything(encoder='vits', features=64, out_channels=[48, 96, 192, 384])
        self.model.load_state_dict(torch.load(model_path, weights_only=True, map_location='cpu'))
        self.model.to(self.device).eval()

    def reset(self):
        # A shot change starts a new temporal context, without loading weights again.
        self.model.transform = None
        self.model.frame_cache_list = []
        self.model.frame_id_list = []
        self.model.id = -1

    def predict(self, rgb):
        import numpy as np

        depth = self.model.infer_video_depth_one(rgb, input_size=392, device=self.device, fp32=self.device == 'cpu')
        if not np.isfinite(depth).all() or depth.max() > 65504:
            raise ValueError('视频深度估计返回了无效画面，请重新处理。')
        return depth
