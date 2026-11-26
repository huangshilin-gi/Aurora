"""Motion compensation and a shared grayscale scale for every frame in a shot."""
import cv2
import numpy as np


def is_scene_cut(previous, current):
    difference = np.abs(current.astype(np.float32) - previous.astype(np.float32)).mean()
    def histogram(rgb):
        values = np.concatenate([cv2.calcHist([rgb], [channel], None, [32], [0, 256]) for channel in range(3)])
        return cv2.normalize(values, None, norm_type=cv2.NORM_L1)
    distance = cv2.compareHist(histogram(previous), histogram(current), cv2.HISTCMP_BHATTACHARYYA)
    return bool(difference > 65 or (difference > 25 and distance > 0.45))


class DepthMotion:
    def __init__(self):
        self.previous_rgb = None
        self.depth = None
        self.shot = 0

    def advance(self, rgb):
        previous = self.previous_rgb
        self.previous_rgb = rgb
        if previous is None:
            return True, False
        if is_scene_cut(previous, rgb):
            self.depth = None
            self.shot += 1
            return True, True
        # Estimate flow at a lower resolution, but warp the full stored depth map.
        height, width = rgb.shape[:2]
        scale = min(1, 384 / max(height, width))
        flow_size = (max(2, round(width * scale)), max(2, round(height * scale)))
        old = cv2.resize(previous, flow_size)
        current = cv2.resize(rgb, flow_size)
        old_gray = cv2.cvtColor(old, cv2.COLOR_RGB2GRAY)
        gray = cv2.cvtColor(current, cv2.COLOR_RGB2GRAY)
        options = (None, 0.5, 3, 21, 3, 5, 1.2, 0)
        backward = cv2.calcOpticalFlowFarneback(gray, old_gray, *options)
        forward = cv2.calcOpticalFlowFarneback(old_gray, gray, *options)
        y, x = np.mgrid[:gray.shape[0], :gray.shape[1]].astype(np.float32)
        map_x, map_y = x + backward[:, :, 0], y + backward[:, :, 1]
        def warp(value):
            return cv2.remap(value, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        error = np.linalg.norm(backward + warp(forward), axis=2)
        color_difference = current.astype(np.float32) - warp(old).astype(np.float32)
        exposure = np.clip(np.median(color_difference, axis=(0, 1)), -20, 20)
        valid = (error < 1.5) & (np.abs(color_difference - exposure).mean(axis=2) < 28)
        flow = cv2.resize(backward, (width, height))
        flow[:, :, 0] *= width / flow_size[0]
        flow[:, :, 1] *= height / flow_size[1]
        y, x = np.mgrid[:height, :width].astype(np.float32)
        self.depth = cv2.remap(self.depth, x + flow[:, :, 0], y + flow[:, :, 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return bool(valid.mean() < 0.92), False


def depth_to_gray(depth, limits, contrast=1, invert=False):
    low, high = limits
    if high - low < 1e-6:
        return np.full(depth.shape, 128, np.uint8)
    normalized = (depth.astype(np.float32) - low) / (high - low)
    normalized = np.clip((normalized - 0.5) * contrast + 0.5, 0, 1)
    if invert:
        normalized = 1 - normalized
    return np.round(normalized * 255).astype(np.uint8)


class DepthSequence:
    """Spool float depths to disk so normalization never depends on one frame's extrema."""
    def __init__(self, file):
        self.file = file
        self.shape = None
        self.shots = []
        self.samples = {}

    def append(self, depth, shot):
        if self.shape is None:
            self.shape = depth.shape
        if depth.shape != self.shape or not np.isfinite(depth).all():
            raise ValueError('视频深度画面无效，请重新处理。')
        self.file.write(depth.astype(np.float16).tobytes())
        self.shots.append(shot)
        sample = cv2.resize(depth, (32, 32), interpolation=cv2.INTER_NEAREST).reshape(-1)
        self.samples.setdefault(shot, []).append(sample)

    def render(self, contrast=1, invert=False):
        limits = {shot: np.percentile(np.concatenate(samples), [0.5, 99.5]) for shot, samples in self.samples.items()}
        self.file.seek(0)
        byte_count = int(np.prod(self.shape)) * 2
        for shot in self.shots:
            raw = self.file.read(byte_count)
            depth = np.frombuffer(raw, dtype=np.float16).reshape(self.shape)
            yield depth_to_gray(depth, limits[shot], contrast, invert)
