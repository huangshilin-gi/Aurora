'use client';

import { Expand, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { createPortal } from 'react-dom';

type PanoramaLook = { yaw: number; pitch: number; fov: number };

function createShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('无法创建全景渲染器。');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || '无法编译全景渲染器。';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function PanoramaCanvas({
  src,
  look,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
  onDoubleClick,
  className,
}: {
  src: string;
  look: PanoramaLook;
  onPointerDown: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  onWheel: (event: ReactWheelEvent<HTMLCanvasElement>) => void;
  onDoubleClick: () => void;
  className: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const lookRef = useRef(look);
  lookRef.current = look;
  const [error, setError] = useState('');

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext('webgl', { alpha: false, antialias: true, powerPreference: 'low-power' });
    if (!canvas || !gl) {
      setError('此设备不支持全景渲染，请使用支持 WebGL 的浏览器。');
      return;
    }

    let imageTexture: WebGLTexture | null = null;
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let image: HTMLImageElement | null = null;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;

    try {
      const vertexShader = createShader(gl, gl.VERTEX_SHADER, `
        attribute vec2 a_position;
        varying vec2 v_uv;
        void main() {
          v_uv = a_position * 0.5 + 0.5;
          gl_Position = vec4(a_position, 0.0, 1.0);
        }
      `);
      const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, `
        precision highp float;
        uniform sampler2D u_image;
        uniform float u_yaw;
        uniform float u_pitch;
        uniform float u_fov;
        uniform float u_aspect;
        varying vec2 v_uv;
        const float PI = 3.14159265358979323846;
        void main() {
          vec2 screen = v_uv * 2.0 - 1.0;
          screen.x *= u_aspect;
          float rayScale = tan(u_fov * 0.5);
          vec3 ray = normalize(vec3(screen.x * rayScale, screen.y * rayScale, -1.0));
          float cp = cos(u_pitch);
          float sp = sin(u_pitch);
          ray = vec3(ray.x, ray.y * cp - ray.z * sp, ray.y * sp + ray.z * cp);
          float cy = cos(u_yaw);
          float sy = sin(u_yaw);
          ray = vec3(ray.x * cy - ray.z * sy, ray.y, ray.x * sy + ray.z * cy);
          float longitude = atan(ray.x, -ray.z);
          float latitude = asin(clamp(ray.y, -1.0, 1.0));
          vec2 panoUv = vec2(longitude / (2.0 * PI) + 0.5, 0.5 - latitude / PI);
          gl_FragColor = texture2D(u_image, panoUv);
        }
      `);
      program = gl.createProgram();
      if (!program) throw new Error('无法创建全景渲染程序。');
      gl.attachShader(program, vertexShader);
      gl.attachShader(program, fragmentShader);
      gl.linkProgram(program);
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || '无法连接全景渲染程序。');

      buffer = gl.createBuffer();
      if (!buffer) throw new Error('无法创建全景图形缓冲区。');
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.useProgram(program);
      const position = gl.getAttribLocation(program, 'a_position');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      imageTexture = gl.createTexture();
      if (!imageTexture) throw new Error('无法创建全景图片纹理。');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imageTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(program, 'u_image'), 0);

      const draw = () => {
        if (disposed || !imageTexture || !program) return;
        const bounds = canvas.getBoundingClientRect();
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(bounds.width * pixelRatio));
        const height = Math.max(1, Math.round(bounds.height * pixelRatio));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        gl.viewport(0, 0, width, height);
        gl.useProgram(program);
        gl.uniform1f(gl.getUniformLocation(program, 'u_yaw'), lookRef.current.yaw);
        gl.uniform1f(gl.getUniformLocation(program, 'u_pitch'), lookRef.current.pitch);
        gl.uniform1f(gl.getUniformLocation(program, 'u_fov'), lookRef.current.fov);
        gl.uniform1f(gl.getUniformLocation(program, 'u_aspect'), width / height);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };
      drawRef.current = draw;

      image = new Image();
      if (src.startsWith('http')) image.crossOrigin = 'anonymous';
      image.onload = () => {
        if (disposed || !imageTexture) return;
        gl.bindTexture(gl.TEXTURE_2D, imageTexture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image!);
        setError('');
        draw();
      };
      image.onerror = () => setError('无法加载全景图，请确认图片是有效的 2:1 等距柱状投影。');
      image.src = src;
      resizeObserver = new ResizeObserver(draw);
      resizeObserver.observe(canvas);
      setError('');
    } catch {
      setError('无法初始化全景视图，请检查图片格式或浏览器图形支持。');
    }

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      image?.removeAttribute('src');
      drawRef.current = null;
      if (imageTexture) gl.deleteTexture(imageTexture);
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
    };
  }, [src]);

  useEffect(() => {
    drawRef.current?.();
  }, [look]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-surface">
      <canvas
        ref={canvasRef}
        className={`${className} nodrag nopan nowheel block touch-none cursor-grab active:cursor-grabbing`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        aria-label="360 度全景交互预览，拖动旋转视角，滚轮缩放"
      />
      {error ? <div className="absolute inset-0 flex items-center justify-center bg-black/75 px-5 text-center text-xs leading-5 text-white">{error}</div> : null}
    </div>
  );
}

export function PanoramaViewer({ src, name, interactive = true }: { src: string; name: string; interactive?: boolean }) {
  const [look, setLook] = useState<PanoramaLook>({ yaw: 0, pitch: 0, fov: 1.15 });
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasPanoramaRatio, setHasPanoramaRatio] = useState<boolean | null>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const reset = () => setLook({ yaw: 0, pitch: 0, fov: 1.15 });

  useEffect(() => {
    const image = new Image();
    image.onload = () => setHasPanoramaRatio(Math.abs(image.naturalWidth / image.naturalHeight - 2) < 0.05);
    image.onerror = () => setHasPanoramaRatio(false);
    image.src = src;
    return () => { image.onload = null; image.onerror = null; };
  }, [src]);

  useEffect(() => {
    if (!isExpanded) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsExpanded(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [isExpanded]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!pointer.current || pointer.current.id !== event.pointerId) return;
    const dx = event.clientX - pointer.current.x;
    const dy = event.clientY - pointer.current.y;
    pointer.current.x = event.clientX;
    pointer.current.y = event.clientY;
    setLook((current) => ({ ...current, yaw: current.yaw - dx * 0.005, pitch: Math.max(-1.48, Math.min(1.48, current.pitch + dy * 0.005)) }));
  };
  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (pointer.current?.id === event.pointerId) pointer.current = null;
  };
  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    setLook((current) => ({ ...current, fov: Math.max(0.55, Math.min(1.75, current.fov + event.deltaY * 0.001)) }));
  };
  const handleDoubleClick = () => reset();

  const controls = (expanded: boolean) => (
    <div className="flex items-center gap-1.5">
      <button type="button" className="nodrag grid h-8 w-8 place-items-center rounded-[8px] border border-white/20 bg-black/55 text-white hover:bg-white/10" onClick={reset} title="重置视角" aria-label="重置全景视角"><RotateCcw size={14} /></button>
      {expanded ? (
        <button type="button" className="nodrag grid h-8 w-8 place-items-center rounded-[8px] border border-white/20 bg-black/55 text-white hover:bg-white/10" onClick={() => setIsExpanded(false)} title="关闭全景预览" aria-label="关闭全景预览"><X size={15} /></button>
      ) : (
        <button type="button" className="nodrag grid h-8 w-8 place-items-center rounded-[8px] border border-white/20 bg-black/55 text-white hover:bg-white/10" onClick={() => setIsExpanded(true)} title="放大全景预览" aria-label="放大全景预览"><Expand size={14} /></button>
      )}
    </div>
  );

  return (
    <>
      <div inert={!interactive} className="relative aspect-video overflow-hidden">
        <PanoramaCanvas src={src} look={look} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onWheel={handleWheel} onDoubleClick={handleDoubleClick} className="h-full w-full" />
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-start justify-between gap-2">
          <span className="rounded-[7px] border border-white/15 bg-black/60 px-2 py-1 text-[9px] text-white/85">拖动环视 · 滚轮缩放 · 双击重置</span>
          <div className="pointer-events-auto">{controls(false)}</div>
        </div>
        {hasPanoramaRatio === false ? <span className="pointer-events-none absolute bottom-2 left-2 rounded-[7px] border border-amber-100/20 bg-black/75 px-2 py-1 text-[9px] text-amber-100/90">非 2:1 全景比例，环视会变形</span> : null}
      </div>
      {isExpanded && interactive ? createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/95 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setIsExpanded(false); }}>
          <section className="flex max-h-full w-full max-w-[1440px] flex-col overflow-hidden rounded-[16px] border border-white/15 bg-[#101010] shadow-[0_24px_100px_rgba(0,0,0,.75)]" role="dialog" aria-modal="true" aria-label={`全景查看：${name}`}>
            <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/10 px-4">
              <span className="min-w-0 flex-1 truncate text-xs text-white" title={name}>{name}</span>
              {controls(true)}
            </header>
            <div className="min-h-0 flex-1">
              <PanoramaCanvas src={src} look={look} onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onWheel={handleWheel} onDoubleClick={handleDoubleClick} className="h-full min-h-[min(65vh,720px)] w-full" />
            </div>
            <footer className="shrink-0 border-t border-white/10 px-4 py-2 text-center text-[10px] text-white/55">{hasPanoramaRatio === false ? '此图片不是标准 2:1 等距柱状全景，球面环视会产生变形。' : '拖动旋转视角 · 滚轮缩放 · 双击重置'}</footer>
          </section>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
