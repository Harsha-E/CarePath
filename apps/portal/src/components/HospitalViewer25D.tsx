import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  facilityToThree,
  type FacilityModel,
  type NavigationGraph,
  type Space,
} from "../../../../contracts/ts/index.ts";
import { createHospitalMaterials, type HospitalMaterialSet } from "../lib/pbrMaterials.ts";
import type { ComputedRoute } from "../lib/router.ts";
import { classifyFloorSpaces } from "../lib/arch3d/roomClassifier.ts";
import { generateFloorFurniture } from "../lib/arch3d/placementEngine.ts";
import { validateFacilityScene } from "../lib/arch3d/sceneValidator.ts";
import { buildFurnitureAsset } from "../lib/arch3d/assetBuilders.ts";
import { mergeStaticGroupMeshes } from "../lib/pipelines/geometryMerge.ts";
import {
  buildElevatorShaftInSpace,
  buildFloorSlabsGroup,
  buildFloorWallsGroup,
  buildSpaceShape,
  buildStaircaseInSpace,
} from "../lib/arch3d/architectureBuilder.ts";
import type {
  LayerVisibility,
  PlacedAsset,
  PresentationMode,
  QualityPreset,
  SceneAssetOverrides,
  SceneValidationIssue,
  SelectableEntity,
} from "../lib/arch3d/types.ts";

interface Props {
  facility: FacilityModel;
  navGraph: NavigationGraph;
  activeFloorId: string | "all";
  viewMode: "isometric" | "topdown";
  presentationMode?: PresentationMode;
  explodeFactor?: number;
  quality?: QualityPreset;
  layers?: LayerVisibility;
  assetOverrides?: SceneAssetOverrides;
  route: ComputedRoute | null;
  selectedSpaceId: string | null;
  selectedEntity?: SelectableEntity | null;
  autoRotate?: boolean;
  resetSignal?: number;
  onSelectSpace?: (spaceId: string | null) => void;
  onSelectEntity?: (entity: SelectableEntity | null) => void;
  onSceneReport?: (report: { assets: PlacedAsset[]; issues: SceneValidationIssue[] }) => void;
}

const DEFAULT_LAYERS: LayerVisibility = {
  walls: true,
  windows: true,
  furniture: false,
  labels: true,
  navOverlay: true,
  openings: true,
};

const SPACE_TINTS: Record<Space["type"], number> = {
  lobby: 0xeaf4fc,
  corridor: 0xd0efe6,
  room: 0xf7fafc,
  waiting: 0xeaf2fa,
  elevator_shaft: 0x76c2cf,
  stairwell: 0xf0d6ae,
  ramp: 0xbfdff5,
  restroom: 0xe2f2f5,
  restricted: 0xf7e1e1,
  outdoor: 0xdff0e3,
  service: 0xeaf0f5,
};

function makeLabelSprite(text: string, cache: Map<string, { tex: THREE.CanvasTexture; w: number; h: number }>): THREE.Sprite {
  let entry = cache.get(text);
  if (!entry) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.font = "600 22px 'Plus Jakarta Sans', -apple-system, sans-serif";
    const width = Math.max(96, Math.ceil(ctx.measureText(text).width) + 26);
    canvas.width = width;
    canvas.height = 44;

    ctx.fillStyle = "rgba(24, 34, 52, 0.86)";
    ctx.beginPath();
    ctx.roundRect(0, 3, width, 38, 19);
    ctx.fill();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.font = "600 20px 'Plus Jakarta Sans', -apple-system, sans-serif";
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, width / 2, 22);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    entry = { tex, w: width / 64, h: 44 / 64 };
    cache.set(text, entry);
  }
  const mat = new THREE.SpriteMaterial({ map: entry.tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(entry.w, entry.h, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function disposeGroupResources(group: THREE.Group, sharedMats: HospitalMaterialSet, sharedGeoms?: Set<THREE.BufferGeometry>) {
  const shared = new Set<THREE.Material>(
    Object.values(sharedMats).filter((v): v is THREE.Material => v instanceof THREE.Material)
  );
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (!sharedGeoms?.has(obj.geometry)) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !shared.has(m)) m.dispose();
      }
    } else if (obj instanceof THREE.Sprite) {
      // Cached label textures are disposed on viewer unmount.
      obj.material.dispose();
    }
  });
}

function computeFacilityCenter(facility: FacilityModel) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const bld of facility.buildings) {
    for (const flr of bld.floors) {
      minX = Math.min(minX, flr.bounds_m.min_x);
      maxX = Math.max(maxX, flr.bounds_m.max_x);
      minY = Math.min(minY, flr.bounds_m.min_y);
      maxY = Math.max(maxY, flr.bounds_m.max_y);
    }
  }
  if (!Number.isFinite(minX)) {
    return { cx: 12, cy: 7, span: 28 };
  }
  const span = Math.max(18, Math.max(maxX - minX, maxY - minY));
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, span };
}

export function HospitalViewer25D({
  facility,
  navGraph,
  activeFloorId,
  viewMode,
  presentationMode = "cutaway_multi",
  explodeFactor = 0,
  quality = "balanced",
  layers = DEFAULT_LAYERS,
  assetOverrides,
  route,
  selectedSpaceId,
  selectedEntity = null,
  autoRotate = false,
  resetSignal = 0,
  onSelectSpace,
  onSelectEntity,
  onSceneReport,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [contextLost, setContextLost] = useState(false);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneGroupRef = useRef<THREE.Group | null>(null);
  const overlayGroupRef = useRef<THREE.Group | null>(null);
  const floorElevOffsetRef = useRef<Map<string, number>>(new Map());
  const requestRenderRef = useRef<() => void>(() => {});
  const autoRotateRef = useRef(autoRotate && viewMode === "isometric");
  autoRotateRef.current = autoRotate && viewMode === "isometric";
  const matsRef = useRef<HospitalMaterialSet | null>(null);
  const floorGroupsRef = useRef<Map<string, THREE.Group>>(new Map());
  const guideLinesGroupRef = useRef<THREE.Group | null>(null);
  const labelTexCacheRef = useRef<Map<string, { tex: THREE.CanvasTexture; w: number; h: number }>>(new Map());
  const unitBoxGeomRef = useRef<THREE.BoxGeometry | null>(null);
  const onSelectSpaceRef = useRef(onSelectSpace);
  const onSelectEntityRef = useRef(onSelectEntity);
  onSelectSpaceRef.current = onSelectSpace;
  onSelectEntityRef.current = onSelectEntity;

  // Deterministic classification + placement + validation across all floors.
  const sceneData = useMemo(() => {
    const allAssets: PlacedAsset[] = [];
    const placementIssues: SceneValidationIssue[] = [];
    const classificationsByFloor = new Map<string, ReturnType<typeof classifyFloorSpaces>>();

    for (const bld of facility.buildings) {
      for (const floor of bld.floors) {
        const cls = classifyFloorSpaces(floor.spaces);
        classificationsByFloor.set(floor.id, cls);
        const res = generateFloorFurniture(floor, cls, assetOverrides);
        allAssets.push(...res.assets);
        placementIssues.push(...res.issues);
      }
    }
    const issues = validateFacilityScene(facility, allAssets, placementIssues);
    return { allAssets, issues, classificationsByFloor };
  }, [facility, assetOverrides]);

  useEffect(() => {
    onSceneReport?.({ assets: sceneData.allAssets, issues: sceneData.issues });
  }, [sceneData, onSceneReport]);

  // Initialize Three.js PBR architectural studio scene (rebuilt only on quality change).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf2f6fa);

    const camera = new THREE.PerspectiveCamera(
      36,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.1,
      600
    );
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: quality !== "performance",
      powerPreference: "high-performance",
    });
    const maxDpr = quality === "high" ? 2 : quality === "balanced" ? 1.25 : 1;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.shadowMap.type =
      quality === "performance" ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.03;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const mats = createHospitalMaterials(quality);
    matsRef.current = mats;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.14;
    controls.rotateSpeed = 0.9;
    controls.panSpeed = 1.0;
    controls.zoomSpeed = 1.15;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.minDistance = 3;
    controls.maxDistance = 140;
    // Middle mouse wheel hold = Hand / Pan (like Tinkercad / Kodular / CAD)
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    controls.screenSpacePanning = true;
    controlsRef.current = controls;

    let pointerDownPos = { x: 0, y: 0 };
    let isInteracting = false;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.cursor = "grab";
    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      if (e.button === 1 || e.button === 0 || e.button === 2) {
        if (e.button === 1) e.preventDefault();
        renderer.domElement.style.cursor = "grabbing";
      }
    };
    const onPointerUp = () => {
      renderer.domElement.style.cursor = "grab";
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("auxclick", onAuxClick);

    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    unitBoxGeomRef.current = unitBox;

    // Studio daylight architectural lighting
    scene.add(new THREE.HemisphereLight(0xfdfeff, 0xc4d4e4, 0.92));

    const keyLight = new THREE.DirectionalLight(0xfff9f0, 1.38);
    keyLight.position.set(34, 52, 28);
    keyLight.castShadow = true;
    const mapSize = quality === "high" ? 2048 : quality === "balanced" ? 1024 : 512;
    keyLight.shadow.mapSize.set(mapSize, mapSize);
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.032;
    scene.add(keyLight);
    keyLightRef.current = keyLight;

    const fillLight = new THREE.DirectionalLight(0xd9ebff, 0.56);
    fillLight.position.set(-30, 28, -26);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 0.25);
    rimLight.position.set(0, 18, -38);
    scene.add(rimLight);

    // Soft shadow-catching architectural plinth ground
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 180),
      new THREE.ShadowMaterial({ opacity: 0.14 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.28;
    ground.receiveShadow = true;
    scene.add(ground);

    const group = new THREE.Group();
    scene.add(group);
    sceneGroupRef.current = group;

    const overlayGroup = new THREE.Group();
    scene.add(overlayGroup);
    overlayGroupRef.current = overlayGroup;

    const guideLinesGroup = new THREE.Group();
    scene.add(guideLinesGroup);
    guideLinesGroupRef.current = guideLinesGroup;

    let rafId = 0;
    let needsRender = true;
    const renderFrame = () => {
      rafId = 0;
      const moved = controls.update();
      if (needsRender || moved || isInteracting || autoRotateRef.current) {
        renderer.render(scene, camera);
        needsRender = false;
      }
      if (isInteracting || autoRotateRef.current || moved) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };
    const requestRender = () => {
      needsRender = true;
      if (!rafId) rafId = requestAnimationFrame(renderFrame);
    };
    requestRenderRef.current = requestRender;

    const onControlsStart = () => {
      isInteracting = true;
      requestRender();
    };
    const onControlsEnd = () => {
      isInteracting = false;
      requestRender();
    };
    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      requestRenderRef.current();
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    const onControlsChange = () => {
      requestRender();
    };
    controls.addEventListener("start", onControlsStart);
    controls.addEventListener("end", onControlsEnd);
    controls.addEventListener("change", onControlsChange);

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    ro.observe(container);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const handleClick = (ev: MouseEvent) => {
      if (!sceneGroupRef.current) return;
      // Skip expensive full-scene raycast when the pointer was dragged to orbit/pan.
      if (Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y) > 4) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(sceneGroupRef.current.children, true);

      // Walk up parents to find the richest selectable metadata (asset > opening > wall > space).
      let foundEntity: SelectableEntity | null = null;
      for (const hit of hits) {
        let cur: THREE.Object3D | null = hit.object;
        while (cur) {
          const ud = cur.userData;
          if (ud?.selectKind === "asset") {
            foundEntity = {
              kind: "asset",
              id: ud.entityId,
              floorId: ud.floorId,
              assetId: ud.assetId,
              spaceId: ud.spaceId,
              name: ud.name,
              dimensions: ud.dimensions,
              origin: ud.origin,
              confidence: ud.confidence,
            };
            break;
          }
          if (ud?.selectKind === "opening") {
            foundEntity = {
              kind: "opening",
              id: ud.entityId,
              floorId: ud.floorId,
              name: ud.name,
              dimensions: ud.dimensions,
              meta: ud.meta,
            };
            break;
          }
          if (ud?.selectKind === "wall") {
            foundEntity = {
              kind: "wall",
              id: ud.entityId,
              floorId: ud.floorId,
              name: `Wall ${ud.entityId}`,
              dimensions: ud.dimensions,
              meta: ud.meta,
            };
            break;
          }
          if (ud?.spaceId) {
            foundEntity = {
              kind: "space",
              id: String(ud.spaceId),
              floorId: String(ud.floorId ?? ""),
              name: String(ud.spaceName ?? ud.spaceId),
              dimensions: ud.dimensions,
              meta: ud.meta,
            };
            break;
          }
          cur = cur.parent;
        }
        if (foundEntity) break;
      }

      onSelectEntityRef.current?.(foundEntity);
      onSelectSpaceRef.current?.(
        foundEntity?.kind === "space"
          ? foundEntity.id
          : foundEntity?.kind === "asset"
            ? foundEntity.spaceId
            : null
      );
    };
    renderer.domElement.addEventListener("click", handleClick);

    requestRender();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      controls.removeEventListener("start", onControlsStart);
      controls.removeEventListener("end", onControlsEnd);
      controls.removeEventListener("change", onControlsChange);
      ro.disconnect();
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("auxclick", onAuxClick);
      renderer.domElement.removeEventListener("click", handleClick);
      const sharedGeoms = unitBoxGeomRef.current ? new Set<THREE.BufferGeometry>([unitBoxGeomRef.current]) : undefined;
      disposeGroupResources(group, mats, sharedGeoms);
      disposeGroupResources(overlayGroup, mats, sharedGeoms);
      disposeGroupResources(guideLinesGroup, mats, sharedGeoms);
      floorGroupsRef.current.clear();
      unitBoxGeomRef.current?.dispose();
      unitBoxGeomRef.current = null;
      for (const entry of labelTexCacheRef.current.values()) entry.tex.dispose();
      labelTexCacheRef.current.clear();
      mats.dispose();
      envTex.dispose();
      pmrem.dispose();
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [quality]);

  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    ctrl.autoRotate = autoRotate && viewMode === "isometric";
    ctrl.autoRotateSpeed = 1.1;
    requestRenderRef.current();
  }, [autoRotate, viewMode]);

  // Fit camera & directional shadow frustum to facility bounds.
  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    const keyLight = keyLightRef.current;
    if (!cam || !ctrl) return;

    const { cx, cy, span } = computeFacilityCenter(facility);
    const allFloors = facility.buildings.flatMap((b) => b.floors);
    const activeFloor = allFloors.find((f) => f.id === activeFloorId);
    const baseElev = activeFloor
      ? activeFloor.elevation_m
      : (allFloors.reduce((acc, f) => acc + f.elevation_m, 0) / Math.max(1, allFloors.length)) +
        (presentationMode === "exploded" ? explodeFactor * 2.5 : 0);

    const [tx, ty, tz] = facilityToThree(cx, cy, baseElev);

    if (keyLight) {
      const s = span * 0.95;
      keyLight.shadow.camera.left = -s;
      keyLight.shadow.camera.right = s;
      keyLight.shadow.camera.top = s;
      keyLight.shadow.camera.bottom = -s;
      keyLight.shadow.camera.near = 5;
      keyLight.shadow.camera.far = Math.max(140, span * 4.5);
      keyLight.shadow.camera.updateProjectionMatrix();
      keyLight.position.set(tx + span * 1.1, ty + span * 1.75, tz + span * 0.95);
      keyLight.target.position.set(tx, ty, tz);
      keyLight.target.updateMatrixWorld();
    }

    if (viewMode === "topdown") {
      ctrl.target.set(tx, ty, tz);
      cam.position.set(tx, ty + span * 1.45, tz + 0.01);
    } else {
      ctrl.target.set(tx, ty, tz);
      cam.position.set(tx + span * 0.92, ty + span * 0.88, tz + span * 1.05);
    }
    ctrl.update();
    if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
    requestRenderRef.current();
  }, [viewMode, activeFloorId, facility, resetSignal, presentationMode]);

  // Build per-floor static 2.5D groups ONCE per facility/layer/quality change (zero rebuild on floor switch or explode!).
  useEffect(() => {
    const group = sceneGroupRef.current;
    const mats = matsRef.current;
    if (!group || !mats) return;

    const sharedGeoms = unitBoxGeomRef.current ? new Set<THREE.BufferGeometry>([unitBoxGeomRef.current]) : undefined;
    disposeGroupResources(group, mats, sharedGeoms);
    while (group.children.length > 0) {
      group.remove(group.children[0]!);
    }
    floorGroupsRef.current.clear();

    const depts = new Map(facility.departments.map((d) => [d.id, d.color_hex]));
    const floors = facility.buildings.flatMap((b) => b.floors);
    const tintMatCache = new Map<string, THREE.Material>();
    const getTintedMat = (kind: "corr" | "service" | "tile", base: THREE.Material, tintHex: number) => {
      const key = `${kind}_${tintHex}`;
      let cached = tintMatCache.get(key);
      if (!cached) {
        const cloned = base.clone() as THREE.MeshStandardMaterial;
        cloned.color.setHex(tintHex);
        cached = cloned;
        tintMatCache.set(key, cached);
      }
      return cached;
    };

    const wallHeight = floors.length > 1 && presentationMode === "cutaway_multi" ? 2.25 : 2.75;
    const unitBox = unitBoxGeomRef.current ?? new THREE.BoxGeometry(1, 1, 1);

    floors.forEach((floor) => {
      const floorGroup = new THREE.Group();
      floorGroup.name = `floor_${floor.id}`;
      // Built in local floor space (y = 0); positioned dynamically by the fast layout effect below.
      const localElev = 0;

      // 1. Polygon-derived architectural floor slab
      floorGroup.add(buildFloorSlabsGroup(floor, localElev, mats));

      // 2. Spaces with cached PBR ceramic/terrazzo/vinyl finishes & courtyard holes
      const clsMap = sceneData.classificationsByFloor.get(floor.id);
      for (const space of floor.spaces) {
        const shape = buildSpaceShape(space);
        if (!shape) continue;

        const isElev = space.type === "elevator_shaft";
        const isStair = space.type === "stairwell";
        const deptHex = space.department_id ? depts.get(space.department_id) : undefined;
        const tintColor = deptHex
          ? new THREE.Color(deptHex).lerp(new THREE.Color(0xf6f9fc), 0.78).getHex()
          : SPACE_TINTS[space.type] ?? 0xf2f6fa;

        const floorGeom = new THREE.ExtrudeGeometry(shape, {
          depth: 0.08,
          bevelEnabled: false,
        });
        floorGeom.rotateX(-Math.PI / 2);

        let mat: THREE.Material;
        if (space.type === "corridor" || space.type === "lobby") {
          mat = getTintedMat("corr", mats.corridorFloor, tintColor);
        } else if (space.type === "service" || space.type === "restricted") {
          mat = getTintedMat("service", mats.concreteFloor, tintColor);
        } else {
          mat = getTintedMat("tile", mats.tileFloor, tintColor);
        }

        const mesh = new THREE.Mesh(floorGeom, mat);
        mesh.position.y = localElev + 0.005;
        mesh.receiveShadow = true;
        const cls = clsMap?.get(space.id);
        mesh.userData = {
          spaceId: space.id,
          floorId: floor.id,
          spaceName: space.name,
          meta: cls
            ? `${cls.category.replace(/_/g, " ")} (${Math.round(cls.confidence * 100)}%)`
            : space.type,
        };
        floorGroup.add(mesh);

        // Actual vertical circulation structures
        if (isStair) {
          const stair = buildStaircaseInSpace(space, localElev + 0.08, floor.floor_to_floor_height_m, mats);
          if (stair) floorGroup.add(stair);
        } else if (isElev) {
          const shaft = buildElevatorShaftInSpace(
            space,
            localElev + 0.08,
            Math.min(2.7, floor.floor_to_floor_height_m - 0.1),
            mats
          );
          if (shaft) floorGroup.add(shaft);
        }

        if (layers.labels && activeFloorId !== "all") {
          const [lx, ly, lz] = facilityToThree(
            space.label_point[0],
            space.label_point[1],
            localElev + (isElev || isStair ? 3.1 : 1.45)
          );
          const labelText = space.type === "corridor" ? "Walkway" : space.room_code ? space.room_code : space.name;
          const label = makeLabelSprite(labelText, labelTexCacheRef.current);
          label.position.set(lx, ly, lz);
          floorGroup.add(label);
        }
      }

      // 3. Architectural walls merged per material (pixel-identical, drastically fewer draw calls!)
      if (layers.walls) {
        const rawWalls = buildFloorWallsGroup(floor, localElev + 0.08, wallHeight, layers.windows, mats);
        const { mergedRoot } = mergeStaticGroupMeshes(rawWalls);
        floorGroup.add(mergedRoot);
      }

      // 4. Doors / Openings inside carved wall gaps (reuse single unit BoxGeometry across all doors)
      if (layers.openings) {
        for (const opn of floor.openings) {
          const [dx, dy, dz] = facilityToThree(opn.center[0], opn.center[1], localElev + 0.08);
          const doorGroup = new THREE.Group();
          doorGroup.position.set(dx, dy, dz);
          doorGroup.rotation.y = ((90 - opn.angle_deg) * Math.PI) / 180;
          doorGroup.userData = {
            selectKind: "opening",
            entityId: opn.id,
            floorId: floor.id,
            name: `${opn.kind.replace(/_/g, " ")} (${opn.id})`,
            dimensions: `${opn.width_m.toFixed(2)} m wide × 2.10 m high`,
            meta: opn.accessibility.wheelchair_accessible ? "Wheelchair accessible" : "Standard opening",
          };

          const leaf = new THREE.Mesh(
            unitBox,
            opn.accessibility.wheelchair_accessible ? mats.doorLeafAccessible : mats.doorLeafStandard
          );
          leaf.scale.set(opn.width_m * 0.92, 2.04, 0.08);
          leaf.position.set(0, 1.02, 0);
          doorGroup.add(leaf);

          const header = new THREE.Mesh(unitBox, mats.doorFrame);
          header.scale.set(opn.width_m + 0.14, 0.1, 0.22);
          header.position.y = 2.09;
          doorGroup.add(header);

          for (const side of [-1, 1]) {
            const jamb = new THREE.Mesh(unitBox, mats.doorFrame);
            jamb.scale.set(0.08, 2.1, 0.22);
            jamb.position.set((side * (opn.width_m + 0.06)) / 2, 1.05, 0);
            doorGroup.add(jamb);
          }
          floorGroup.add(doorGroup);
        }
      }

      // 5. Room-aware procedural furniture & medical equipment
      if (layers.furniture) {
        const floorAssets = sceneData.allAssets.filter((a) => a.floorId === floor.id);
        for (const ast of floorAssets) {
          const [ax, ay, az] = facilityToThree(ast.x, ast.y, localElev + 0.085 + ast.zOffsetM);
          const assetGroup = buildFurnitureAsset(ast.assetId, mats);
          assetGroup.position.set(ax, ay, az);
          assetGroup.rotation.y = ast.rotationRad;
          assetGroup.userData = {
            selectKind: "asset",
            entityId: ast.id,
            floorId: ast.floorId,
            assetId: ast.assetId,
            spaceId: ast.spaceId,
            name: ast.label,
            dimensions: `${ast.widthM.toFixed(2)} × ${ast.depthM.toFixed(2)} × ${ast.heightM.toFixed(2)} m`,
            origin: ast.origin,
            confidence: ast.confidence,
          };
          floorGroup.add(assetGroup);
        }
      }

      // 6. Per-floor navigation nodes as InstancedMesh (max 2 draw calls per floor)
      if (layers.navOverlay) {
        const floorNodes = navGraph.nodes.filter((n) => n.floor_id === floor.id);
        const entrances = floorNodes.filter((n) => n.kind === "entrance");
        const others = floorNodes.filter((n) => n.kind !== "entrance");
        const dotGeom = new THREE.SphereGeometry(0.12, 8, 8);
        const dummy = new THREE.Object3D();

        if (entrances.length > 0) {
          const entMat = new THREE.MeshStandardMaterial({ color: 0x28b5a8, roughness: 0.35, metalness: 0.15 });
          const entInst = new THREE.InstancedMesh(dotGeom, entMat, entrances.length);
          entrances.forEach((n, i) => {
            const [nx, ny, nz] = facilityToThree(n.x, n.y, localElev + 0.22);
            dummy.position.set(nx, ny, nz);
            dummy.updateMatrix();
            entInst.setMatrixAt(i, dummy.matrix);
          });
          entInst.instanceMatrix.needsUpdate = true;
          floorGroup.add(entInst);
        }

        if (others.length > 0) {
          const othMat = new THREE.MeshStandardMaterial({ color: 0x7b90a8, roughness: 0.35, metalness: 0.15 });
          const othInst = new THREE.InstancedMesh(dotGeom, othMat, others.length);
          others.forEach((n, i) => {
            const [nx, ny, nz] = facilityToThree(n.x, n.y, localElev + 0.22);
            dummy.position.set(nx, ny, nz);
            dummy.updateMatrix();
            othInst.setMatrixAt(i, dummy.matrix);
          });
          othInst.instanceMatrix.needsUpdate = true;
          floorGroup.add(othInst);
        }
      }

      floorGroup.position.y = floor.elevation_m;
      group.add(floorGroup);
      floorGroupsRef.current.set(floor.id, floorGroup);
    });

    if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
    requestRenderRef.current();
  }, [
    facility,
    navGraph,
    presentationMode === "cutaway_multi",
    layers,
    sceneData,
    quality,
  ]);

  // Ultra-fast floor visibility & exploded-slider layout pass (0 ms — ZERO geometry rebuild!)
  useEffect(() => {
    const mats = matsRef.current;
    const guideGroup = guideLinesGroupRef.current;
    const floors = facility.buildings.flatMap((b) => b.floors);
    const visibleSet = new Set(
      (presentationMode === "single_floor" && activeFloorId !== "all"
        ? floors.filter((f) => f.id === activeFloorId)
        : activeFloorId === "all"
          ? floors
          : floors.filter((f) => f.id === activeFloorId)
      ).map((f) => f.id)
    );

    const floorElevOffset = new Map<string, number>();
    const explodeStep = presentationMode === "exploded" ? Math.max(0, explodeFactor) * 5.2 : 0;
    let visIdx = 0;

    for (const floor of floors) {
      const fg = floorGroupsRef.current.get(floor.id);
      const isVisible = visibleSet.has(floor.id);
      if (fg) fg.visible = isVisible;
      if (isVisible) {
        const elev = floor.elevation_m + visIdx * explodeStep;
        floorElevOffset.set(floor.id, elev);
        if (fg) fg.position.y = elev;
        visIdx += 1;
      }
    }
    floorElevOffsetRef.current = floorElevOffset;

    if (guideGroup && mats) {
      disposeGroupResources(guideGroup, mats);
      while (guideGroup.children.length > 0) guideGroup.remove(guideGroup.children[0]!);
      if (presentationMode === "exploded" && visibleSet.size > 1) {
        for (const vc of facility.vertical_connectors) {
          if (vc.stops.length < 2) continue;
          const pts: THREE.Vector3[] = [];
          for (const stop of vc.stops) {
            const elev = floorElevOffset.get(stop.floor_id);
            const node = navGraph.nodes.find((n) => n.id === stop.nav_node_id);
            if (elev === undefined || !node) continue;
            const [vx, vy, vz] = facilityToThree(node.x, node.y, elev + 0.3);
            pts.push(new THREE.Vector3(vx, vy, vz));
          }
          if (pts.length >= 2) {
            const lineGeom = new THREE.BufferGeometry().setFromPoints(pts);
            const line = new THREE.Line(
              lineGeom,
              new THREE.LineDashedMaterial({
                color: vc.wheelchair_accessible ? 0x28b5a8 : 0xf3981a,
                dashSize: 0.45,
                gapSize: 0.25,
              })
            );
            line.computeLineDistances();
            guideGroup.add(line);
          }
        }
      }
    }

    if (rendererRef.current) rendererRef.current.shadowMap.needsUpdate = true;
    requestRenderRef.current();
  }, [facility, navGraph, activeFloorId, presentationMode, explodeFactor, layers, quality]);

  // Lightweight dynamic overlay (selection highlight + active route) — never rebuilds static building geometry!
  useEffect(() => {
    const overlay = overlayGroupRef.current;
    const mats = matsRef.current;
    if (!overlay || !mats) return;

    disposeGroupResources(overlay, mats);
    while (overlay.children.length > 0) {
      overlay.remove(overlay.children[0]!);
    }

    const floorElevOffset = floorElevOffsetRef.current;
    const floors = facility.buildings.flatMap((b) => b.floors);

    // Selected space highlight slab overlay
    const selSpaceId =
      selectedSpaceId ?? (selectedEntity?.kind === "space" ? selectedEntity.id : null);
    if (selSpaceId) {
      for (const floor of floors) {
        const elev = floorElevOffset.get(floor.id);
        if (elev === undefined) continue;
        const space = floor.spaces.find((s) => s.id === selSpaceId);
        if (!space) continue;
        const shape = buildSpaceShape(space);
        if (!shape) continue;
        const hlGeom = new THREE.ExtrudeGeometry(shape, { depth: 0.095, bevelEnabled: false });
        hlGeom.rotateX(-Math.PI / 2);
        const hlMesh = new THREE.Mesh(hlGeom, mats.selectHighlight);
        hlMesh.position.y = elev + 0.012;
        overlay.add(hlMesh);
        break;
      }
    }

    // Selected asset ring overlay
    if (layers.furniture && selectedEntity?.kind === "asset") {
      const ast = sceneData.allAssets.find((a) => a.id === selectedEntity.id);
      const elev = ast ? floorElevOffset.get(ast.floorId) : undefined;
      if (ast && elev !== undefined) {
        const [ax, , az] = facilityToThree(ast.x, ast.y, elev + 0.085 + ast.zOffsetM);
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(
            Math.max(ast.widthM, ast.depthM) * 0.56,
            Math.max(ast.widthM, ast.depthM) * 0.65,
            24
          ),
          mats.selectHighlight
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(ax, elev + 0.11, az);
        overlay.add(ring);
      }
    }

    // Active A* navigation path ribbon across floors (exact polyline — never curves into walls!)
    if (layers.navOverlay && route && route.found && route.nodes.length >= 2) {
      const points = route.nodes.map((n) => {
        const elev = floorElevOffset.get(n.floor_id) ?? n.z_m;
        const [px, py, pz] = facilityToThree(n.x, n.y, elev + 0.52);
        return new THREE.Vector3(px, py, pz);
      });
      const curvePath = new THREE.CurvePath<THREE.Vector3>();
      for (let i = 1; i < points.length; i++) {
        if (points[i - 1].distanceToSquared(points[i]) > 1e-6) {
          curvePath.add(new THREE.LineCurve3(points[i - 1], points[i]));
        }
      }
      if (curvePath.curves.length > 0) {
        const segCount = Math.max(12, curvePath.curves.length * 4);
        // Subtle wider walkable corridor clearance guide underneath the route ribbon
        const haloTube = new THREE.Mesh(
          new THREE.TubeGeometry(curvePath, segCount, 0.42, 6, false),
          new THREE.MeshBasicMaterial({
            color: 0x7ee0d5,
            transparent: true,
            opacity: 0.24,
            depthWrite: false,
          })
        );
        haloTube.position.y = -0.26;
        overlay.add(haloTube);

        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curvePath, segCount, 0.19, 8, false),
          new THREE.MeshStandardMaterial({
            color: 0x28b5a8,
            emissive: 0x168077,
            emissiveIntensity: 0.35,
            roughness: 0.25,
            metalness: 0.12,
          })
        );
        overlay.add(tube);
      }

      const startMarker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.4, 0.44, 0.2, 16),
        new THREE.MeshStandardMaterial({ color: 0xf3981a, roughness: 0.3 })
      );
      startMarker.position.copy(points[0]);
      overlay.add(startMarker);

      const endMarker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.4, 0.44, 0.2, 16),
        new THREE.MeshStandardMaterial({ color: 0x28b5a8, roughness: 0.3 })
      );
      endMarker.position.copy(points[points.length - 1]);
      overlay.add(endMarker);
    }

    requestRenderRef.current();
  }, [
    facility,
    route,
    selectedSpaceId,
    selectedEntity,
    layers.furniture,
    layers.navOverlay,
    sceneData,
    activeFloorId,
    presentationMode,
    explodeFactor,
    quality,
  ]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", minHeight: 500 }}>
      <div
        ref={containerRef}
        style={{ width: "100%", height: "100%", minHeight: 500, borderRadius: 24, overflow: "hidden" }}
        aria-label="Interactive PBR 2.5D hospital model studio"
      />
      {contextLost && (
        <div
          className="notice notice-warning"
          style={{
            position: "absolute",
            inset: 16,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            borderRadius: 20,
            textAlign: "center",
            zIndex: 10,
          }}
        >
          <strong>WebGL graphics context lost</strong>
          <span style={{ fontSize: 12.5 }}>
            Your device reclaimed GPU memory. Switch to 2D Editor &amp; QA or wait for recovery.
          </span>
        </div>
      )}
    </div>
  );
}
