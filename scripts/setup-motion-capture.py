"""Install the isolated Video Depth Anything model export environment."""
import pathlib
import subprocess
import sys
import venv

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNTIME = ROOT / '.motion-runtime'
sys.path.insert(0, str(ROOT / 'scripts/motion-capture'))
from runtime_assets import MODEL_NAME, MODEL_URL, MODEL_SHA256, verify_file, download, install_source


def main():
    python = RUNTIME / ('Scripts/python.exe' if __import__('os').name == 'nt' else 'bin/python')
    if not python.exists():
        venv.create(RUNTIME, with_pip=True)
    subprocess.run([str(python), '-m', 'pip', 'install', '--disable-pip-version-check',
                    '--no-cache-dir', '-r', str(ROOT / 'scripts/motion-capture/requirements.txt')], check=True)
    model = RUNTIME / MODEL_NAME
    try:
        verify_file(model, MODEL_SHA256)
        valid_model = True
    except ValueError:
        valid_model = False
    if not valid_model:
        temporary = model.with_suffix('.download')
        try:
            download(MODEL_URL, temporary, python)
            verify_file(temporary, MODEL_SHA256)
            temporary.replace(model)
        finally:
            temporary.unlink(missing_ok=True)
    install_source(RUNTIME, python)
    subprocess.run([str(python), '-c', 'import torch'], check=True)
    print('浏览器深度模型导出环境已就绪。')


if __name__ == '__main__':
    main()
