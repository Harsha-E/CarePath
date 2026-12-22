/**
 * Procedural PBR textures and clinical architectural materials for CarePath 2.5D.
 * Zero external assets or unverified licenses. Supports quality presets.
 */

import * as THREE from "three";
import type { QualityPreset } from "./arch3d/types.ts";

export interface HospitalMaterialSet {
  floorSlab: THREE.MeshStandardMaterial;
  slabEdge: THREE.MeshStandardMaterial;
  tileFloor: THREE.MeshStandardMaterial;
  corridorFloor: THREE.MeshStandardMaterial;
  vinylFloor: THREE.MeshStandardMaterial;
  concreteFloor: THREE.MeshStandardMaterial;
  exteriorWall: THREE.MeshStandardMaterial;
  interiorWall: THREE.MeshStandardMaterial;
  wallCap: THREE.MeshStandardMaterial;
  wainscot: THREE.MeshStandardMaterial;
  baseboard: THREE.MeshStandardMaterial;
  doorFrame: THREE.MeshStandardMaterial;
  doorLeafAccessible: THREE.MeshPhysicalMaterial;
  doorLeafStandard: THREE.MeshPhysicalMaterial;
  windowFrame: THREE.MeshStandardMaterial;
  windowGlass: THREE.MeshPhysicalMaterial;
  windowSill: THREE.MeshStandardMaterial;
  shaftGlass: THREE.MeshPhysicalMaterial;
  stairConcrete: THREE.MeshStandardMaterial;
  furnitureWhite: THREE.MeshStandardMaterial;
  furnitureLinen: THREE.MeshStandardMaterial;
  furnitureTeal: THREE.MeshStandardMaterial;
  furnitureBlue: THREE.MeshStandardMaterial;
  furnitureSlate: THREE.MeshStandardMaterial;
  furnitureCharcoal: THREE.MeshStandardMaterial;
  furnitureWood: THREE.MeshStandardMaterial;
  furnitureMetal: THREE.MeshStandardMaterial;
  stainlessSteel: THREE.MeshStandardMaterial;
  medicalPlastic: THREE.MeshStandardMaterial;
  emergencyRed: THREE.MeshStandardMaterial;
  screenGlow: THREE.MeshStandardMaterial;
  rubberDark: THREE.MeshStandardMaterial;
  mirrorSurface: THREE.MeshStandardMaterial;
  ceramicWhite: THREE.MeshStandardMaterial;
  plantPot: THREE.MeshStandardMaterial;
  plantLeaf: THREE.MeshStandardMaterial;
  plantLeafDark: THREE.MeshStandardMaterial;
  selectHighlight: THREE.MeshStandardMaterial;
  dispose: () => void;
}

function makeCanvas(size = 256): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function configureRepeat(
  tex: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number,
  isColor = true,
  anisotropy = 4
) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createTileTextures(
  baseHex: string,
  groutHex: string,
  anisotropy: number,
  speckleCount = 420
) {
  const size = 256;
  const [cColor, ctxC] = makeCanvas(size);
  const [cRough, ctxR] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);

  ctxC.fillStyle = baseHex;
  ctxC.fillRect(0, 0, size, size);
  ctxR.fillStyle = "#5c5c5c";
  ctxR.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#dcdcdc";
  ctxB.fillRect(0, 0, size, size);

  for (let i = 0; i < speckleCount; i += 1) {
    const x = (i * 73) % size;
    const y = (i * 139) % size;
    const r = (i % 3) + 0.5;
    ctxC.fillStyle =
      i % 3 === 0
        ? "rgba(150,174,198,0.16)"
        : i % 2 === 0
          ? "rgba(195,212,226,0.14)"
          : "rgba(255,255,255,0.28)";
    ctxC.beginPath();
    ctxC.arc(x, y, r, 0, Math.PI * 2);
    ctxC.fill();
  }

  ctxC.strokeStyle = groutHex;
  ctxC.lineWidth = 2.5;
  ctxR.strokeStyle = "#d0d0d0";
  ctxR.lineWidth = 3.5;
  ctxB.strokeStyle = "#6e6e6e";
  ctxB.lineWidth = 3.5;
  for (const pos of [0, size / 2, size]) {
    for (const ctx of [ctxC, ctxR, ctxB]) {
      ctx.beginPath();
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
      ctx.stroke();
    }
  }

  return {
    map: configureRepeat(new THREE.CanvasTexture(cColor), 0.65, 0.65, true, anisotropy),
    roughnessMap: configureRepeat(new THREE.CanvasTexture(cRough), 0.65, 0.65, false, anisotropy),
    bumpMap: configureRepeat(new THREE.CanvasTexture(cBump), 0.65, 0.65, false, anisotropy),
  };
}

function createPlasterTextures(baseHex: string, anisotropy: number) {
  const size = 256;
  const [cColor, ctxC] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);

  ctxC.fillStyle = baseHex;
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#808080";
  ctxB.fillRect(0, 0, size, size);

  for (let i = 0; i < 650; i += 1) {
    const x = (i * 97) % size;
    const y = (i * 53) % size;
    const shade = 115 + (i % 24);
    ctxC.fillStyle = `rgba(176,192,210,${(i % 5) * 0.01})`;
    ctxC.fillRect(x, y, 3, 2);
    ctxB.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctxB.fillRect(x, y, 2, 2);
  }

  return {
    map: configureRepeat(new THREE.CanvasTexture(cColor), 1.5, 1.0, true, anisotropy),
    bumpMap: configureRepeat(new THREE.CanvasTexture(cBump), 1.5, 1.0, false, anisotropy),
  };
}

function createWoodTextures(anisotropy: number) {
  const size = 256;
  const [cColor, ctxC] = makeCanvas(size);
  ctxC.fillStyle = "#c9a882";
  ctxC.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y += 3) {
    const wave = Math.sin(y * 0.11) * 8 + ((y * 17) % 9);
    ctxC.fillStyle = wave > 4 ? "rgba(138, 102, 66, 0.16)" : "rgba(232, 208, 178, 0.16)";
    ctxC.fillRect(0, y, size, 2);
  }
  return configureRepeat(new THREE.CanvasTexture(cColor), 1.2, 1.2, true, anisotropy);
}

export function createHospitalMaterials(quality: QualityPreset = "balanced"): HospitalMaterialSet {
  const textures: THREE.Texture[] = [];
  const materials: THREE.Material[] = [];

  const trackTex = <T extends THREE.Texture>(t: T) => {
    textures.push(t);
    return t;
  };
  const trackMat = <T extends THREE.Material>(m: T) => {
    materials.push(m);
    return m;
  };

  const anisotropy = quality === "high" ? 8 : quality === "balanced" ? 4 : 1;
  // Double-pass transmission doubles GPU frame cost; reserve for explicit high quality only.
  const useTransmission = quality === "high";

  const roomTile = createTileTextures("#f5f8fb", "#dde5ee", anisotropy, 460);
  const corrTile = createTileTextures("#e5edf5", "#d0dce8", anisotropy, 520);
  const extPlaster = createPlasterTextures("#ecf1f6", anisotropy);
  const intPlaster = createPlasterTextures("#f9fbfd", anisotropy);
  const woodTex = createWoodTextures(anisotropy);

  [
    roomTile.map,
    roomTile.roughnessMap,
    roomTile.bumpMap,
    corrTile.map,
    corrTile.roughnessMap,
    corrTile.bumpMap,
    extPlaster.map,
    extPlaster.bumpMap,
    intPlaster.map,
    intPlaster.bumpMap,
    woodTex,
  ].forEach(trackTex);

  return {
    floorSlab: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe2e9f1,
        roughness: 0.78,
        metalness: 0.04,
      })
    ),
    slabEdge: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc8d4e2,
        roughness: 0.68,
        metalness: 0.06,
      })
    ),
    tileFloor: trackMat(
      new THREE.MeshStandardMaterial({
        map: roomTile.map,
        roughnessMap: quality === "performance" ? undefined : roomTile.roughnessMap,
        bumpMap: quality === "performance" ? undefined : roomTile.bumpMap,
        bumpScale: 0.016,
        roughness: 0.85,
        metalness: 0.04,
      })
    ),
    corridorFloor: trackMat(
      new THREE.MeshStandardMaterial({
        map: corrTile.map,
        roughnessMap: quality === "performance" ? undefined : corrTile.roughnessMap,
        bumpMap: quality === "performance" ? undefined : corrTile.bumpMap,
        bumpScale: 0.014,
        roughness: 0.8,
        metalness: 0.05,
      })
    ),
    vinylFloor: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdce7ef,
        roughness: 0.48,
        metalness: 0.03,
      })
    ),
    concreteFloor: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd4dce4,
        roughness: 0.88,
        metalness: 0.02,
      })
    ),
    exteriorWall: trackMat(
      new THREE.MeshStandardMaterial({
        map: extPlaster.map,
        bumpMap: quality === "performance" ? undefined : extPlaster.bumpMap,
        bumpScale: 0.012,
        roughness: 0.85,
        metalness: 0.02,
      })
    ),
    interiorWall: trackMat(
      new THREE.MeshStandardMaterial({
        map: intPlaster.map,
        bumpMap: quality === "performance" ? undefined : intPlaster.bumpMap,
        bumpScale: 0.008,
        roughness: 0.83,
        metalness: 0.02,
      })
    ),
    wallCap: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc5d3e1,
        roughness: 0.62,
        metalness: 0.08,
      })
    ),
    wainscot: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x7cb8cb,
        roughness: 0.44,
        metalness: 0.05,
      })
    ),
    baseboard: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x62778f,
        roughness: 0.56,
        metalness: 0.12,
      })
    ),
    doorFrame: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x8ea0b5,
        roughness: 0.28,
        metalness: 0.72,
      })
    ),
    doorLeafAccessible: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x62c5ba,
        roughness: 0.18,
        metalness: 0.06,
        transmission: useTransmission ? 0.2 : 0,
        thickness: 0.1,
        transparent: true,
        opacity: 0.9,
      })
    ),
    doorLeafStandard: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xefc07c,
        roughness: 0.24,
        metalness: 0.05,
        transmission: useTransmission ? 0.12 : 0,
        thickness: 0.1,
        transparent: true,
        opacity: 0.92,
      })
    ),
    windowFrame: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x718399,
        roughness: 0.28,
        metalness: 0.78,
      })
    ),
    windowGlass: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xbadff0,
        roughness: 0.08,
        metalness: 0.05,
        transmission: useTransmission ? 0.58 : 0,
        ior: 1.48,
        transparent: true,
        opacity: 0.46,
        side: THREE.DoubleSide,
      })
    ),
    windowSill: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd6dfe8,
        roughness: 0.5,
        metalness: 0.12,
      })
    ),
    shaftGlass: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x78c7d4,
        roughness: 0.1,
        metalness: 0.08,
        transmission: useTransmission ? 0.42 : 0,
        ior: 1.45,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
      })
    ),
    stairConcrete: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdce4ec,
        roughness: 0.78,
        metalness: 0.04,
      })
    ),
    furnitureWhite: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf7fafc, roughness: 0.4, metalness: 0.04 })
    ),
    furnitureLinen: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.88, metalness: 0.0 })
    ),
    furnitureTeal: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x4b9cad, roughness: 0.65, metalness: 0.03 })
    ),
    furnitureBlue: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5c8ab5, roughness: 0.68, metalness: 0.03 })
    ),
    furnitureSlate: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x8ea3b8, roughness: 0.68, metalness: 0.04 })
    ),
    furnitureCharcoal: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x3b4859, roughness: 0.58, metalness: 0.08 })
    ),
    furnitureWood: trackMat(
      new THREE.MeshStandardMaterial({
        map: woodTex,
        roughness: 0.62,
        metalness: 0.03,
      })
    ),
    furnitureMetal: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x9fb0c2, roughness: 0.3, metalness: 0.76 })
    ),
    stainlessSteel: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xd3dce4, roughness: 0.2, metalness: 0.9 })
    ),
    medicalPlastic: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xe6edf4, roughness: 0.34, metalness: 0.04 })
    ),
    emergencyRed: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xd24b4b, roughness: 0.38, metalness: 0.08 })
    ),
    screenGlow: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x163142,
        emissive: 0x2da9b5,
        emissiveIntensity: 0.55,
        roughness: 0.18,
        metalness: 0.12,
      })
    ),
    rubberDark: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x242c36, roughness: 0.85, metalness: 0.05 })
    ),
    mirrorSurface: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xdcebf5, roughness: 0.06, metalness: 0.95 })
    ),
    ceramicWhite: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xfbfdff, roughness: 0.18, metalness: 0.06 })
    ),
    plantPot: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xdce4ed, roughness: 0.56, metalness: 0.04 })
    ),
    plantLeaf: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x529b68, roughness: 0.72, metalness: 0.02 })
    ),
    plantLeafDark: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x3f7c54, roughness: 0.76, metalness: 0.02 })
    ),
    selectHighlight: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x28b5a8,
        emissive: 0x117a70,
        emissiveIntensity: 0.25,
        roughness: 0.35,
        metalness: 0.1,
      })
    ),
    dispose: () => {
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}

/** Legacy convenience builders preserved for compatibility. */
export function buildHospitalBed(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.22, 2.04), mats.furnitureMetal);
  base.position.y = 0.28;
  base.castShadow = true;
  base.receiveShadow = true;
  g.add(base);
  const mattress = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.2, 1.92), mats.furnitureLinen);
  mattress.position.y = 0.49;
  mattress.castShadow = true;
  g.add(mattress);
  const blanket = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.22, 1.24), mats.furnitureTeal);
  blanket.position.set(0, 0.51, 0.32);
  blanket.castShadow = true;
  g.add(blanket);
  const pillow = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.36), mats.furnitureWhite);
  pillow.position.set(0, 0.63, -0.68);
  g.add(pillow);
  const headboard = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.78, 0.08), mats.furnitureSlate);
  headboard.position.set(0, 0.56, -0.98);
  headboard.castShadow = true;
  g.add(headboard);
  return g;
}

export function buildReceptionDesk(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.96, 0.74), mats.furnitureWhite);
  body.position.y = 0.48;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);
  const frontAccent = new THREE.Mesh(new THREE.BoxGeometry(2.62, 0.56, 0.06), mats.wainscot);
  frontAccent.position.set(0, 0.36, 0.37);
  g.add(frontAccent);
  const top = new THREE.Mesh(new THREE.BoxGeometry(2.72, 0.09, 0.88), mats.furnitureWood);
  top.position.y = 0.99;
  top.castShadow = true;
  g.add(top);
  return g;
}

export function buildPottedPlant(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.38, 14), mats.plantPot);
  pot.position.y = 0.19;
  pot.castShadow = true;
  g.add(pot);
  for (const [ox, oy, oz, r, dark] of [
    [0, 0.6, 0, 0.27, false],
    [-0.16, 0.52, 0.1, 0.19, true],
    [0.16, 0.53, -0.08, 0.18, false],
  ] as const) {
    const foliage = new THREE.Mesh(
      new THREE.DodecahedronGeometry(r, 1),
      dark ? mats.plantLeafDark : mats.plantLeaf
    );
    foliage.position.set(ox, oy, oz);
    foliage.castShadow = true;
    g.add(foliage);
  }
  return g;
}

export function buildWaitingBench(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.14, 0.54), mats.furnitureSlate);
  seat.position.y = 0.44;
  seat.castShadow = true;
  g.add(seat);
  const back = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.42, 0.1), mats.furnitureTeal);
  back.position.set(0, 0.7, -0.22);
  back.castShadow = true;
  g.add(back);
  for (const lx of [-0.84, 0.84]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.42), mats.furnitureMetal);
    leg.position.set(lx, 0.21, 0);
    g.add(leg);
  }
  return g;
}
