import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  facilityToThree,
  type FacilityModel,
  type NavigationGraph,
  type Space,
} from "../../../../contracts/ts/index.ts";
import {
  buildHospitalBed,
  buildPottedPlant,
  buildReceptionDesk,
  buildWaitingBench,
  createHospitalMaterials,
  type HospitalMaterialSet,
} from "../lib/pbrMaterials.ts";
import type { ComputedRoute } from "../lib/router.ts";

interface Props {
  facility: FacilityModel;
  navGraph: NavigationGraph;
  activeFloorId: string | "all";
  viewMode: "isometric" | "topdown";
  route: ComputedRoute | null;
  selectedSpaceId: string | null;
  autoRotate?: boolean;
  resetSignal?: number;
  onSelectSpace?: (spaceId: string | null) => void;
}

const SPACE_TINTS: Record<Space["type"], number> = {
  lobby: 0xeef5fb,
  corridor: 0xe5eff7,
  room: 0xf6f9fc,
  waiting: 0xeaf2fa,
  elevator_shaft: 0x76c2cf,
  stairwell: 0xf0d6ae,
  ramp: 0xbfdff5,
  restroom: 0xe2f2f5,
  restricted: 0xf7e1e1,
  outdoor: 0xdff0e3,
  service: 0xeaf0f5,
};

function makeLabelSprite(text: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = "600 26px 'Plus Jakarta Sans', -apple-system, sans-serif";
  const width = Math.max(120, Math.ceil(ctx.measureText(text).width) + 34);
  canvas.width = width;
  canvas.height = 52;

  ctx.fillStyle = "rgba(30, 39, 56, 0.84)";
  ctx.beginPath();
  ctx.roundRect(0, 4, width, 44, 22);
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.font = "600 24px 'Plus Jakarta Sans', -apple-system, sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, 26);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(width / 58, 52 / 58, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function spaceBounds(ring: Array<[number, number]>) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    w: maxX - minX,
    h: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

export function HospitalViewer25D({
  facility,
  navGraph,
  activeFloorId,
  viewMode,
  route,
  selectedSpaceId,
  autoRotate = false,
  resetSignal = 0,
  onSelectSpace,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const sceneGroupRef = useRef<THREE.Group | null>(null);
  const matsRef = useRef<HospitalMaterialSet | null>(null);

  // Initialize Three.js PBR studio scene once.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf3f6fa);

    const camera = new THREE.PerspectiveCamera(
      38,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      500
    );
    camera.position.set(34, 29, 20);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    // Studio IBL environment for soft PBR ceramic/glass/metal reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const mats = createHospitalMaterials();
    matsRef.current = mats;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.target.set(12, 1.5, -7);
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.minDistance = 8;
    controls.maxDistance = 90;
    controls.update();
    controlsRef.current = controls;

    // Three-point daylight architectural cutaway lighting
    scene.add(new THREE.HemisphereLight(0xffffff, 0xcad9e8, 0.95));

    const keyLight = new THREE.DirectionalLight(0xfffaf2, 1.35);
    keyLight.position.set(30, 46, 26);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 120;
    keyLight.shadow.camera.left = -36;
    keyLight.shadow.camera.right = 36;
    keyLight.shadow.camera.top = 36;
    keyLight.shadow.camera.bottom = -36;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.035;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xd9eaff, 0.55);
    fillLight.position.set(-28, 26, -24);
    scene.add(fillLight);

    // Clean soft shadow-catching diorama floor plane (replaces harsh grid)
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 140),
      new THREE.ShadowMaterial({ opacity: 0.14 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(12, -0.26, -7);
    ground.receiveShadow = true;
    scene.add(ground);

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
      mats.dispose();
      envTex.dispose();
      pmrem.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [onSelectSpace]);

  // Toggle smooth 2.5D turnaround (auto-orbit).
  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    ctrl.autoRotate = autoRotate && viewMode === "isometric";
    ctrl.autoRotateSpeed = 1.2;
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
      cam.position.set(34, centerElev + 26, 20);
    }
    ctrl.update();
  }, [viewMode, activeFloorId, facility, resetSignal]);

  // Rebuild procedural PBR 2.5D geometry whenever canonical facility/route/selection changes.
  useEffect(() => {
    const group = sceneGroupRef.current;
    const mats = matsRef.current;
    if (!group || !mats) return;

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

      // Grounded architectural slab with soft bevelled plinth look
      const [sx, sy, sz] = facilityToThree(cx, cy, elev - 0.14);
      const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.9, 0.28, h + 0.9), mats.floorSlab);
      slab.position.set(sx, sy, sz);
      slab.receiveShadow = true;
      slab.castShadow = true;
      group.add(slab);

      // Spaces with textured PBR terrazzo / ceramic tile finishes
      for (const space of floor.spaces) {
        const ring = space.polygon[0];
        if (!ring || ring.length < 3) continue;
        const shape = new THREE.Shape();
        ring.forEach(([px, py], i) => {
          if (i === 0) shape.moveTo(px, py);
          else shape.lineTo(px, py);
        });
        const isSelected = space.id === selectedSpaceId;
        const isShaft = space.type === "elevator_shaft" || space.type === "stairwell";
        const deptHex = space.department_id ? depts.get(space.department_id) : undefined;
        const tintColor = isSelected
          ? 0x28b5a8
          : deptHex
            ? new THREE.Color(deptHex).lerp(new THREE.Color(0xf6f9fc), 0.78).getHex()
            : SPACE_TINTS[space.type] ?? 0xf2f6fa;

        const geom = new THREE.ExtrudeGeometry(shape, {
          depth: isShaft ? 2.6 : 0.14,
          bevelEnabled: !isShaft,
          bevelThickness: 0.02,
          bevelSize: 0.02,
          bevelSegments: 2,
        });
        geom.rotateX(-Math.PI / 2);

        let mat: THREE.Material;
        if (isShaft) {
          mat = mats.shaftGlass;
        } else if (isSelected) {
          mat = new THREE.MeshStandardMaterial({
            color: tintColor,
            roughness: 0.35,
            metalness: 0.08,
          });
        } else if (space.type === "corridor" || space.type === "lobby") {
          const cloned = mats.corridorFloor.clone();
          cloned.color.setHex(tintColor);
          mat = cloned;
        } else {
          const cloned = mats.tileFloor.clone();
          cloned.color.setHex(tintColor);
          mat = cloned;
        }

        const mesh = new THREE.Mesh(geom, mat);
        mesh.position.y = elev + 0.01;
        mesh.receiveShadow = true;
        mesh.castShadow = isShaft;
        mesh.userData = { spaceId: space.id };
        group.add(mesh);

        // Subtle architectural diorama interior props (non-blocking visual realism)
        const sb = spaceBounds(ring);
        if (!isShaft && sb.w >= 3.2 && sb.h >= 3.0) {
          const [px, py, pz] = facilityToThree(sb.cx, sb.cy, elev + 0.15);
          if (space.type === "room" && sb.w >= 3.4 && sb.h >= 3.4) {
            const bed = buildHospitalBed(mats);
            bed.position.set(px - Math.min(0.6, sb.w * 0.15), py, pz);
            group.add(bed);
            const plant = buildPottedPlant(mats);
            const [plx, ply, plz] = facilityToThree(sb.maxX - 0.8, sb.maxY - 0.8, elev + 0.15);
            plant.position.set(plx, ply, plz);
            group.add(plant);
          } else if (space.type === "lobby" || space.type === "waiting") {
            const bench = buildWaitingBench(mats);
            bench.position.set(px, py, pz - Math.min(0.8, sb.h * 0.18));
            group.add(bench);
            if (sb.w >= 5.0) {
              const desk = buildReceptionDesk(mats);
              desk.position.set(px, py, pz + Math.min(1.0, sb.h * 0.22));
              group.add(desk);
            }
          }
        }

        // Destination pill label sprite
        const [lx, ly, lz] = facilityToThree(
          space.label_point[0],
          space.label_point[1],
          elev + (isShaft ? 3.25 : 1.35)
        );
        const label = makeLabelSprite(space.name);
        label.position.set(lx, ly, lz);
        group.add(label);
      }

      // Architectural plaster walls + clinical teal wainscot + baseboard + top cutaway cap
      const wallHeight = activeFloorId === "all" ? 2.15 : 2.75;
      for (const wall of floor.walls) {
        for (let i = 0; i < wall.centerline.length - 1; i++) {
          const [x1, y1] = wall.centerline[i];
          const [x2, y2] = wall.centerline[i + 1];
          const len = Math.hypot(x2 - x1, y2 - y1);
          if (len < 0.05) continue;
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;
          const angle = Math.atan2(y2 - y1, x2 - x1);

          const wallGroup = new THREE.Group();
          const [wx, wy, wz] = facilityToThree(midX, midY, elev);
          wallGroup.position.set(wx, wy, wz);
          wallGroup.rotation.y = angle;

          const body = new THREE.Mesh(
            new THREE.BoxGeometry(len, wallHeight, wall.thickness_m),
            wall.is_exterior ? mats.exteriorWall : mats.interiorWall
          );
          body.position.y = wallHeight / 2;
          body.castShadow = true;
          body.receiveShadow = true;
          wallGroup.add(body);

          // Clinical blue-teal wainscot dado band along lower wall
          const wainscot = new THREE.Mesh(
            new THREE.BoxGeometry(len + 0.01, 0.85, wall.thickness_m + 0.018),
            mats.wainscot
          );
          wainscot.position.y = 0.56;
          wainscot.receiveShadow = true;
          wallGroup.add(wainscot);

          // Grounded baseboard trim
          const baseboard = new THREE.Mesh(
            new THREE.BoxGeometry(len + 0.02, 0.14, wall.thickness_m + 0.03),
            mats.baseboard
          );
          baseboard.position.y = 0.07;
          wallGroup.add(baseboard);

          // Crisp cutaway architectural cap on top of walls
          const cap = new THREE.Mesh(
            new THREE.BoxGeometry(len + 0.02, 0.09, wall.thickness_m + 0.025),
            mats.wallCap
          );
          cap.position.y = wallHeight + 0.045;
          cap.receiveShadow = true;
          wallGroup.add(cap);

          group.add(wallGroup);
        }
      }

      // Openings / Doors with brushed aluminum frames & translucent frosted glass leaf
      for (const opn of floor.openings) {
        const [dx, dy, dz] = facilityToThree(opn.center[0], opn.center[1], elev);
        const doorGroup = new THREE.Group();
        doorGroup.position.set(dx, dy, dz);
        doorGroup.rotation.y = ((90 - opn.angle_deg) * Math.PI) / 180;

        const leaf = new THREE.Mesh(
          new THREE.BoxGeometry(opn.width_m, 2.08, 0.12),
          opn.accessibility.wheelchair_accessible ? mats.doorLeafAccessible : mats.doorLeafStandard
        );
        leaf.position.y = 1.04;
        leaf.castShadow = true;
        doorGroup.add(leaf);

        const header = new THREE.Mesh(
          new THREE.BoxGeometry(opn.width_m + 0.16, 0.12, 0.24),
          mats.doorFrame
        );
        header.position.y = 2.12;
        doorGroup.add(header);

        for (const side of [-1, 1]) {
          const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.09, 2.12, 0.24), mats.doorFrame);
          jamb.position.set((side * (opn.width_m + 0.08)) / 2, 1.06, 0);
          doorGroup.add(jamb);
        }

        group.add(doorGroup);
      }

      // Subtle navigation nodes on visible floors
      for (const n of navGraph.nodes) {
        if (n.floor_id !== floor.id) continue;
        const [nx, ny, nz] = facilityToThree(n.x, n.y, elev + 0.24);
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.14, 14, 14),
          new THREE.MeshStandardMaterial({
            color: n.kind === "entrance" ? 0x28b5a8 : 0x7a8fa6,
            roughness: 0.35,
            metalness: 0.2,
          })
        );
        dot.position.set(nx, ny, nz);
        group.add(dot);
      }
    }

    // Active A* navigation path ribbon across floors (clinical Mint-Teal glow tube)
    if (route && route.found && route.nodes.length >= 2) {
      const points = route.nodes.map((n) => {
        const [px, py, pz] = facilityToThree(n.x, n.y, n.z_m + 0.48);
        return new THREE.Vector3(px, py, pz);
      });
      const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.08);
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.max(28, points.length * 12), 0.2, 12, false),
        new THREE.MeshStandardMaterial({
          color: 0x28b5a8,
          emissive: 0x168077,
          emissiveIntensity: 0.35,
          roughness: 0.25,
          metalness: 0.15,
        })
      );
      group.add(tube);

      const startMarker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.46, 0.22, 24),
        new THREE.MeshStandardMaterial({ color: 0xf3981a, roughness: 0.3 })
      );
      startMarker.position.copy(points[0]);
      group.add(startMarker);

      const endMarker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.46, 0.22, 24),
        new THREE.MeshStandardMaterial({ color: 0x28b5a8, roughness: 0.3 })
      );
      endMarker.position.copy(points[points.length - 1]);
      group.add(endMarker);
    }
  }, [facility, navGraph, activeFloorId, route, selectedSpaceId]);

  return (
    <div
      ref={containerRef}
      style={{ width: "100%", height: "100%", minHeight: 480, borderRadius: 24, overflow: "hidden" }}
      aria-label="Interactive PBR 2.5D hospital cutaway viewer"
    />
  );
}
