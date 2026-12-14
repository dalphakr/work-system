import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type BufferGeometry,
  Color,
  DirectionalLight,
  HemisphereLight,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

/** Reads a GitHub stl block, which holds an ASCII STL model. */
export function readStlSource(source: string): BufferGeometry {
  if (!/^\s*solid\b/i.test(source))
    throw new Error("Write the model as ASCII STL that starts with solid.");
  const geometry = new STLLoader().parse(source);
  const positions = geometry.getAttribute("position");
  if (!positions?.count) throw new Error("This stl block has no facets.");
  for (const value of positions.array)
    if (!Number.isFinite(value))
      throw new Error("This stl block has an invalid vertex.");
  return geometry;
}

function tokenColor(element: HTMLElement, token: string) {
  const value = getComputedStyle(element).getPropertyValue(token).trim();
  return new Color(value || "#808080");
}

function drawModel(element: HTMLElement, geometry: BufferGeometry) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  element.append(renderer.domElement);

  geometry.computeVertexNormals();
  geometry.center();
  geometry.computeBoundingSphere();
  const radius = geometry.boundingSphere?.radius || 1;

  const scene = new Scene();
  scene.add(new HemisphereLight(0xffffff, 0x808080, 2));
  const light = new DirectionalLight(0xffffff, 1.5);
  light.position.set(1, 2, 3);
  scene.add(light);
  const material = new MeshStandardMaterial({
    color: tokenColor(element, "--chart-2"),
    metalness: 0.1,
    roughness: 0.6,
  });
  scene.add(new Mesh(geometry, material));

  const camera = new PerspectiveCamera(40, 1, radius / 100, radius * 100);
  camera.position.set(radius * 1.6, radius * 1.2, radius * 2.2);
  const controls = new OrbitControls(camera, renderer.domElement);
  // Wheel zoom would trap page scrolling while the pointer is over the model.
  controls.enableZoom = false;
  const render = () => renderer.render(scene, camera);
  controls.addEventListener("change", render);

  const resize = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = element;
    if (!width || !height) return;
    renderer.setSize(width, height);
    camera.aspect = width / height;
    // Keep the whole model in view in a narrow frame as well as a wide one.
    const halfVertical = MathUtils.degToRad(camera.fov / 2);
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
    camera.position.setLength(
      (radius * 1.1) / Math.sin(Math.min(halfVertical, halfHorizontal)),
    );
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(element);

  return () => {
    resize.disconnect();
    controls.dispose();
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
}

export default function StlModel({
  source,
  fallback,
}: {
  source: string;
  fallback: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const read = useMemo(() => {
    try {
      return { geometry: readStlSource(source) };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "Invalid STL model.",
      };
    }
  }, [source]);
  const geometry = read.geometry;

  useEffect(() => {
    const element = container.current;
    if (!element || !geometry) return;
    let dispose: () => void;
    try {
      dispose = drawModel(element, geometry);
    } catch {
      // WebGLRenderer throws when the browser can't create a WebGL context.
      setUnavailable(true);
      return;
    }
    return () => {
      dispose();
      geometry.dispose();
    };
  }, [geometry]);

  const error =
    read.error ?? (unavailable ? "3D view isn't available here." : undefined);
  if (error)
    return (
      <div className="work-markdown-block-error">
        <p role="alert">{error}</p>
        {fallback}
      </div>
    );
  return (
    <div
      ref={container}
      className="work-markdown-model"
      role="img"
      aria-label="3D model"
    />
  );
}
