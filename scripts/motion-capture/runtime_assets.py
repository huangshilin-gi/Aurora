"""Pinned, verified upstream source and weights for local video depth inference."""
import hashlib
import pathlib
import shutil
import ssl
import subprocess
import tarfile
import tempfile
import urllib.request

MODEL_NAME = 'video_depth_anything_vits.pth'
MODEL_SHA256 = '13379300b739e659f076a59d52e9801bd8d38c541a7e71f73bbca4dcfb013609'
MODEL_URL = f'https://huggingface.co/depth-anything/Video-Depth-Anything-Small/resolve/main/{MODEL_NAME}'
SOURCE_REVISION = '4f5ae23172ba60fd7bc11ef671cca678842c7072'
SOURCE_SHA256 = 'c6b168840ef9c3bea586eb60cda474d01b840843cc68dee58eee36e11ab6c087'
SOURCE_URL = f'https://codeload.github.com/DepthAnything/Video-Depth-Anything/tar.gz/{SOURCE_REVISION}'
SOURCE_DIRECTORY = 'video-depth-anything'


def verify_file(path, expected):
    path = pathlib.Path(path)
    if not path.is_file():
        raise ValueError('视频深度环境尚未安装，请运行 npm run setup:motion。')
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError('视频深度文件校验失败，请重新运行 npm run setup:motion。')


def download(url, destination, python):
    certificates = subprocess.check_output([str(python), '-c', 'import certifi; print(certifi.where())'], text=True).strip()
    with urllib.request.urlopen(url, context=ssl.create_default_context(cafile=certificates), timeout=120) as response:
        with pathlib.Path(destination).open('wb') as output:
            shutil.copyfileobj(response, output)


def install_source(runtime, python):
    destination = runtime / SOURCE_DIRECTORY
    marker = destination / 'SOURCE_REVISION'
    if marker.is_file() and marker.read_text().strip() == SOURCE_REVISION and (destination / 'video_depth_anything/video_depth_stream.py').is_file():
        return
    with tempfile.TemporaryDirectory(prefix='depth-source-', dir=runtime) as directory:
        staging = pathlib.Path(directory)
        archive = staging / 'source.tar.gz'
        download(SOURCE_URL, archive, python)
        verify_file(archive, SOURCE_SHA256)
        extracted = staging / 'extracted'
        with tarfile.open(archive) as source:
            for member in source.getmembers():
                relative = pathlib.PurePosixPath(member.name.split('/', 1)[-1])
                if not member.isfile() or relative.is_absolute() or '..' in relative.parts:
                    continue
                name = relative.as_posix()
                if (name.startswith('video_depth_anything/') and name.endswith('.py')) or name in ('utils/util.py', 'LICENSE'):
                    target = extracted / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(member) as input_file, target.open('wb') as output:
                        shutil.copyfileobj(input_file, output)
        (extracted / 'SOURCE_REVISION').write_text(SOURCE_REVISION + '\n')
        if destination.exists():
            shutil.rmtree(destination)
        extracted.replace(destination)
