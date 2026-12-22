import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  facilityToThree,
  type FacilityModel,
  type NavigationGraph,
  type Space,
} from "../../../../contracts/ts/index.ts";
import type { ComputedRoute } from "../lib/router.ts";

interface Props {
  facility: FacilityModel;
  navGraph: NavigationGraph;
  activeFloorId: string | "all";
  viewMode: "isometric" | "topdown";
  autoRotate: boolean;
  resetSignal: number;
  route: ComputedRoute | null;
  selectedSpaceId: string | null;
  onSelectSpace?: (spaceId: string | null) => void;
}

const SPACE_COLORS: Record<Space["type"], number> = {
  lobby: 0xdbeafe,
  corridor: 0xf1f5f9,
  room: 0xe2e8f0,
  waiting: 0xe0e7ff,
  elevator_shaft: 0x0f766e,
  stairwell: 0xd97706,
  ramp: 0x0284c7,
  restroom: 0xcffafe,
  restricted: 0xfecaca,
  outdoor: 0xdcfce7,
  service: 0xe2e8f0,
};

function makeLabelSprite(text: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = "600 28px Inter, -apple-system, sans-serif";
  const width = Math.max(120, Math.ceil(ctx.measureText(text).width) + 32);
  canvas.width = width;
  canvas.height = 54;

  ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
  ctx.beginPath();
  ctx.roundRect(0, 4, width, 44, 12);
  ctx.fill();

  ctx.font = "600 26px Inter, -apple-system, sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, 27);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(width / 55, 54 / 55, 1);
  sprite.renderOrder = 20;
  return sprite;
}

export function HospitalViewer25D({
  facility,
  navGraph,
  activeFloorId,
  viewMode,
  autoRotate,
  resetSignal,
  route,
  selectedSpaceId,
  onSelectSpace,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const sceneGroupRef = useRef<THREE.Group | null>(null);

  // Initialize Three.js scene once.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeef2f6);

    const camera = new THREE.PerspectiveCamera(
      42,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      500
    );
    camera.position.set(32, 28, 18);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(12, 1.5, -7);
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.update();
    controlsRef.current = controls;

    // Clean architectural lighting.
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.15));
    const dir = new THREE.DirectionalLight(0xffffff, 0.9);
    dir.position.set(28, 42, 24);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    scene.add(dir);

    const grid = new THREE.GridHelper(80, 40, 0xcbd5e1, 0xe2e8f0);
    grid.position.set(12, -0.04, -7);
    scene.add(grid);

    const group = new THREE.Group();
    scene.add(group);
    sceneGroupRef.current = group;

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const handleClick = (ev: MouseEvent) => {
      if (!onSelectSpace || !sceneGroupRef.current) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(sceneGroupRef.current.children, true);
      const spaceHit = hits.find((h) => h.object.userData?.spaceId);
      onSelectSpace(spaceHit ? String(spaceHit.object.userData.spaceId) : null);
    };
    renderer.domElement.addEventListener("click", handleClick);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener("click", handleClick);
      controls.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
    };
  }, [onSelectSpace]);

  // Toggle smooth 2.5D turnaround (auto-orbit).
  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    ctrl.autoRotate = autoRotate && viewMode === "isometric";
    ctrl.autoRotateSpeed = 1.6;
  }, [autoRotate, viewMode]);

  // Update camera mode when switching between isometric / top-down / reset view.
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;

    const activeFloor = facility.buildings[0]?.floors.find((f) => f.id === activeFloorId);
    const centerElev = activeFloor ? activeFloor.elevation_m : 1.5;

    if (viewMode === "topdown") {
      ctrl.target.set(12, centerElev, -7);
      cam.position.set(12, centerElev + 36, -6.99);
    } else {
      ctrl.target.set(12, centerElev, -7);
      cam.position.set(32, centerElev + 24, 18);
    }
    ctrl.update();
  }, [viewMode, activeFloorId, facility, resetSignal]);

  // Rebuild procedural 2.5D geometry whenever canonical facility/route/selection changes.
  useEffect(() => {
    const group = sceneGroupRef.current;
    if (!group) return;

    while (group.children.length > 0) {
      const child = group.children.pop()!;
      group.remove(child);
    }

    const depts = new Map(facility.departments.map((d) => [d.id, d.color_hex]));
    const floors = facility.buildings.flatMap((b) => b.floors);
    const visibleFloors =
      activeFloorId === "all" ? floors : floors.filter((f) => f.id === activeFloorId);

    for (const floor of visibleFloors) {
      const elev = floor.elevation_m;
      const w = Math.max(4, floor.bounds_m.max_x - floor.bounds_m.min_x);
      const h = Math.max(4, floor.bounds_m.max_y - floor.bounds_m.min_y);
      const cx = (floor.bounds_m.min_x + floor.bounds_m.max_x) / 2;
      const cy = (floor.bounds_m.min_y + floor.bounds_m.max_y) / 2;

      // Floor slab
      const [sx, sy, sz] = facilityToThree(cx, cy, elev - 0.12);
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.6, 0.24, h + 0.6),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 })
      );
      slab.position.set(sx, sy, sz);
      slab.receiveShadow = true;
      group.add(slab);

      // Spaces (extruded low tiles derived directly from 2D polygon rings)
      for (const space of floor.spaces) {
        const ring = space.polygon[0];
        if (!ring || ring.length < 3) continue;
        const shape = new THREE.Shape();
        ring.forEach(([px, py], i) => {
          // Shape lies in XY, rotated -PI/2 around X -> maps (x, y) to (x, -y) in Three.js XZ!
          if (i === 0) shape.moveTo(px, py);
          else shape.lineTo(px, py);
        });
        const isSelected = space.id === selectedSpaceId;
        const deptHex = space.department_id ? depts.get(space.department_id) : undefined;
        const baseColor = isSelected
          ? 0x2563eb
          : deptHex
            ? new THREE.Color(deptHex).lerp(new THREE.Color(0xffffff), 0.72).getHex()
            : SPACE_COLORS[space.type] ?? 0xe2e8f0;

        const isShaft = space.type === "elevator_shaft" || space.type === "stairwell";
        const geom = new THREE.ExtrudeGeometry(shape, {
          depth: isShaft ? 2.8 : 0.18,
          bevelEnabled: false,
        });
        geom.rotateX(-Math.PI / 2);

        const mat = new THREE.MeshStandardMaterial({
          color: baseColor,
          roughness: 0.65,
          transparent: isShaft,
          opacity: isShaft ? 0.78 : 0.96,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.position.y = elev + 0.01;
        mesh.receiveShadow = true;
        mesh.userData = { spaceId: space.id };
        group.add(mesh);

        // Destination label sprite
        const [lx, ly, lz] = facilityToThree(space.label_point[0], space.label_point[1], elev + (isShaft ? 3.4 : 1.15));
        const label = makeLabelSprite(space.name);
        label.position.set(lx, ly, lz);
        group.add(label);
      }

      // Walls (extruded from authoritative 2D centerlines)
      const wallHeight = activeFloorId === "all" ? 2.2 : 2.8;
      for (const wall of floor.walls) {
        for (let i = 0; i < wall.centerline.length - 1; i++) {
          const [x1, y1] = wall.centerline[i];
          const [x2, y2] = wall.centerline[i + 1];
          const len = Math.hypot(x2 - x1, y2 - y1);
          if (len < 0.05) continue;
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;
          const angle = Math.atan2(y2 - y1, x2 - x1);

          const [wx, wy, wz] = facilityToThree(midX, midY, elev + wallHeight / 2);
          const mesh = new THREE.Mesh(
            new THREE.BoxGeometry(len, wallHeight, wall.thickness_m),
            new THREE.MeshStandardMaterial({
              color: wall.is_exterior ? 0x334155 : 0x64748b,
              roughness: 0.7,
              transparent: activeFloorId === "all",
              opacity: activeFloorId === "all" ? 0.72 : 0.9,
            })
          );
          mesh.position.set(wx, wy, wz);
          mesh.rotation.y = angle;
          mesh.castShadow = true;
          group.add(mesh);
        }
      }

      // Openings / Doors
      for (const opn of floor.openings) {
        const [dx, dy, dz] = facilityToThree(opn.center[0], opn.center[1], elev + 1.05);
        const doorMesh = new THREE.Mesh(
          new THREE.BoxGeometry(opn.width_m, 2.1, 0.28),
          new THREE.MeshStandardMaterial({
            color: opn.accessibility.wheelchair_accessible ? 0x10b981 : 0xf59e0b,
            roughness: 0.45,
          })
        );
        doorMesh.position.set(dx, dy, dz);
        doorMesh.rotation.y = ((90 - opn.angle_deg) * Math.PI) / 180;
        group.add(doorMesh);
      }

      // Subtle graph nodes on visible floors
      for (const n of navGraph.nodes) {
        if (n.floor_id !== floor.id) continue;
        const [nx, ny, nz] = facilityToThree(n.x, n.y, elev + 0.3);
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.18, 12, 12),
          new THREE.MeshStandardMaterial({
            color: n.kind === "entrance" ? 0x059669 : 0x64748b,
          })
        );
        dot.position.set(nx, ny, nz);
        group.add(dot);
      }
    }

    // Render active A* navigation path ribbon across floors
    if (route && route.found && route.nodes.length >= 2) {
      const points = route.nodes.map((n) => {
        const [px, py, pz] = facilityToThree(n.x, n.y, n.z_m + 0.45);
        return new THREE.Vector3(px, py, pz);
      });
      const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.05);
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.max(24, points.length * 10), 0.22, 10, false),
        new THREE.MeshStandardMaterial({
          color: 0x2563eb,
          emissive: 0x1d4ed8,
          emissiveIntensity: 0.35,
          roughness: 0.3,
        })
      );
      group.add(tube);

      const startPt = points[0];
      const endPt = points[points.length - 1];
      const startMarker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.42, 0.2, 20),
        new THREE.MeshStandardMaterial({ color: 0x10b981 })
      );
      startMarker.position.copy(startPt);
      group.add(startMarker);

      const endMarker = new THREE.Mesh(
        new THREE.ConeGeometry(0.45, 1.1, 20),
        new THREE.MeshStandardMaterial({ color: 0xef4444 })
      );
      endMarker.position.set(endPt.x, endPt.y + 0.65, endPt.z);
      endMarker.rotation.x = Math.PI;
      group.add(endMarker);
    }
  }, [facility, navGraph, activeFloorId, route, selectedSpaceId]);

  return <div ref={containerRef} style={{ width: "100%", height: "100%" }} />;
}
