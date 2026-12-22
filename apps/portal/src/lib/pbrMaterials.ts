/**
 * Procedural PBR textures, architectural materials, and subtle interior props
 * for the CarePath 2.5D Hospital Cutaway Viewer (zero external assets).
 */

import * as THREE from "three";

export interface HospitalMaterialSet {
  floorSlab: THREE.MeshStandardMaterial;
  tileFloor: THREE.MeshStandardMaterial;
  corridorFloor: THREE.MeshStandardMaterial;
  exteriorWall: THREE.MeshStandardMaterial;
  interiorWall: THREE.MeshStandardMaterial;
  wallCap: THREE.MeshStandardMaterial;
  wainscot: THREE.MeshStandardMaterial;
  baseboard: THREE.MeshStandardMaterial;
  doorFrame: THREE.MeshStandardMaterial;
  doorLeafAccessible: THREE.MeshPhysicalMaterial;
  doorLeafStandard: THREE.MeshPhysicalMaterial;
  shaftGlass: THREE.MeshPhysicalMaterial;
  furnitureWhite: THREE.MeshStandardMaterial;
  furnitureTeal: THREE.MeshStandardMaterial;
  furnitureSlate: THREE.MeshStandardMaterial;
  furnitureMetal: THREE.MeshStandardMaterial;
  plantPot: THREE.MeshStandardMaterial;
  plantLeaf: THREE.MeshStandardMaterial;
  dispose: () => void;
}

function makeCanvas(size = 256): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  return [c, ctx];
}

function configureRepeat(tex: THREE.CanvasTexture, repeatX: number, repeatY: number, isColor = true) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createTileTextures(baseHex: string, groutHex: string) {
  const size = 256;
  const [cColor, ctxC] = makeCanvas(size);
  const [cRough, ctxR] = makeCanvas(size);
  const [cBump, ctxB] = makeCanvas(size);

  ctxC.fillStyle = baseHex;
  ctxC.fillRect(0, 0, size, size);
  ctxR.fillStyle = "#5c5c5c"; // ~0.36 satin ceramic polish
  ctxR.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#dcdcdc";
  ctxB.fillRect(0, 0, size, size);

  // Subtle terrazzo speckle for clinical realism
  for (let i = 0; i < 420; i += 1) {
    const x = (i * 73) % size;
    const y = (i * 139) % size;
    const r = (i % 3) + 0.6;
    ctxC.fillStyle = i % 2 === 0 ? "rgba(180,198,216,0.18)" : "rgba(255,255,255,0.28)";
    ctxC.beginPath();
    ctxC.arc(x, y, r, 0, Math.PI * 2);
    ctxC.fill();
  }

  // Tile grout lines (2x2 per repeat unit)
  ctxC.strokeStyle = groutHex;
  ctxC.lineWidth = 3;
  ctxR.strokeStyle = "#d0d0d0"; // matte grout
  ctxR.lineWidth = 4;
  ctxB.strokeStyle = "#707070"; // recessed grout
  ctxB.lineWidth = 4;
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
    map: configureRepeat(new THREE.CanvasTexture(cColor), 0.65, 0.65, true),
    roughnessMap: configureRepeat(new THREE.CanvasTexture(cRough), 0.65, 0.65, false),
    bumpMap: configureRepeat(new THREE.CanvasTexture(cBump), 0.65, 0.65, false),
  };
}

function createPlasterTextures(baseHex: string) {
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
    const shade = 115 + (i % 26);
    ctxC.fillStyle = `rgba(180,196,214,${(i % 5) * 0.012})`;
    ctxC.fillRect(x, y, 3, 2);
    ctxB.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctxB.fillRect(x, y, 2, 2);
  }

  return {
    map: configureRepeat(new THREE.CanvasTexture(cColor), 1.5, 1.0, true),
    bumpMap: configureRepeat(new THREE.CanvasTexture(cBump), 1.5, 1.0, false),
  };
}

export function createHospitalMaterials(): HospitalMaterialSet {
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

  const roomTile = createTileTextures("#f5f8fc", "#dfe7f0");
  const corrTile = createTileTextures("#e6eff6", "#d2e0ec");
  const extPlaster = createPlasterTextures("#eef3f8");
  const intPlaster = createPlasterTextures("#f9fbfd");

  [roomTile.map, roomTile.roughnessMap, roomTile.bumpMap, corrTile.map, corrTile.roughnessMap, corrTile.bumpMap, extPlaster.map, extPlaster.bumpMap, intPlaster.map, intPlaster.bumpMap].forEach(trackTex);

  return {
    floorSlab: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe3eaf2,
        roughness: 0.78,
        metalness: 0.04,
      })
    ),
    tileFloor: trackMat(
      new THREE.MeshStandardMaterial({
        map: roomTile.map,
        roughnessMap: roomTile.roughnessMap,
        bumpMap: roomTile.bumpMap,
        bumpScale: 0.018,
        roughness: 0.85,
        metalness: 0.05,
      })
    ),
    corridorFloor: trackMat(
      new THREE.MeshStandardMaterial({
        map: corrTile.map,
        roughnessMap: corrTile.roughnessMap,
        bumpMap: corrTile.bumpMap,
        bumpScale: 0.015,
        roughness: 0.82,
        metalness: 0.06,
      })
    ),
    exteriorWall: trackMat(
      new THREE.MeshStandardMaterial({
        map: extPlaster.map,
        bumpMap: extPlaster.bumpMap,
        bumpScale: 0.012,
        roughness: 0.86,
        metalness: 0.02,
      })
    ),
    interiorWall: trackMat(
      new THREE.MeshStandardMaterial({
        map: intPlaster.map,
        bumpMap: intPlaster.bumpMap,
        bumpScale: 0.01,
        roughness: 0.84,
        metalness: 0.02,
      })
    ),
    wallCap: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xcbd8e6,
        roughness: 0.62,
        metalness: 0.08,
      })
    ),
    wainscot: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x7cb9cc, // signature clinical blue-teal hospital dado band
        roughness: 0.42,
        metalness: 0.06,
      })
    ),
    baseboard: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x6b7f96,
        roughness: 0.55,
        metalness: 0.12,
      })
    ),
    doorFrame: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x93a4b8,
        roughness: 0.3,
        metalness: 0.68,
      })
    ),
    doorLeafAccessible: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x66c9be,
        roughness: 0.18,
        metalness: 0.08,
        transmission: 0.22,
        thickness: 0.1,
        transparent: true,
        opacity: 0.92,
      })
    ),
    doorLeafStandard: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xf4b663,
        roughness: 0.22,
        metalness: 0.06,
        transmission: 0.18,
        thickness: 0.1,
        transparent: true,
        opacity: 0.92,
      })
    ),
    shaftGlass: trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x78c7d4,
        roughness: 0.12,
        metalness: 0.08,
        transmission: 0.45,
        ior: 1.45,
        transparent: true,
        opacity: 0.42,
      })
    ),
    furnitureWhite: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xf7fafc, roughness: 0.42, metalness: 0.04 })
    ),
    furnitureTeal: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x5ca6b8, roughness: 0.62, metalness: 0.04 })
    ),
    furnitureSlate: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x93a8be, roughness: 0.66, metalness: 0.05 })
    ),
    furnitureMetal: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xb0becd, roughness: 0.28, metalness: 0.78 })
    ),
    plantPot: trackMat(
      new THREE.MeshStandardMaterial({ color: 0xdce4ed, roughness: 0.55, metalness: 0.05 })
    ),
    plantLeaf: trackMat(
      new THREE.MeshStandardMaterial({ color: 0x579e6c, roughness: 0.72, metalness: 0.02 })
    ),
    dispose: () => {
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}

/** Build a lightweight procedural hospital bed (patient room diorama prop). */
export function buildHospitalBed(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const base = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.28, 2.0), mats.furnitureMetal);
  base.position.y = 0.28;
  base.castShadow = true;
  base.receiveShadow = true;
  g.add(base);

  const mattress = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.22, 1.9), mats.furnitureWhite);
  mattress.position.y = 0.52;
  mattress.castShadow = true;
  g.add(mattress);

  const blanket = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.24, 1.25), mats.furnitureTeal);
  blanket.position.set(0, 0.54, 0.32);
  blanket.castShadow = true;
  g.add(blanket);

  const pillow = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.12, 0.36), mats.furnitureWhite);
  pillow.position.set(0, 0.67, -0.68);
  g.add(pillow);

  const headboard = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.78, 0.1), mats.furnitureSlate);
  headboard.position.set(0, 0.58, -0.96);
  headboard.castShadow = true;
  g.add(headboard);

  return g;
}

/** Build a clean clinical reception / nurse station desk. */
export function buildReceptionDesk(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.96, 0.72), mats.furnitureWhite);
  body.position.y = 0.48;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const frontAccent = new THREE.Mesh(new THREE.BoxGeometry(2.62, 0.58, 0.08), mats.wainscot);
  frontAccent.position.set(0, 0.36, 0.36);
  g.add(frontAccent);

  const top = new THREE.Mesh(new THREE.BoxGeometry(2.72, 0.09, 0.86), mats.wallCap);
  top.position.y = 0.99;
  top.castShadow = true;
  g.add(top);

  return g;
}

/** Build a subtle potted plant accent for corners/lobbies. */
export function buildPottedPlant(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.38, 14), mats.plantPot);
  pot.position.y = 0.19;
  pot.castShadow = true;
  g.add(pot);

  for (const [ox, oy, oz, r] of [
    [0, 0.58, 0, 0.28],
    [-0.16, 0.5, 0.1, 0.2],
    [0.16, 0.52, -0.08, 0.19],
  ] as const) {
    const foliage = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), mats.plantLeaf);
    foliage.position.set(ox, oy, oz);
    foliage.castShadow = true;
    g.add(foliage);
  }
  return g;
}

/** Build a minimalist 3-seat waiting bench. */
export function buildWaitingBench(mats: HospitalMaterialSet): THREE.Group {
  const g = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.14, 0.55), mats.furnitureSlate);
  seat.position.y = 0.44;
  seat.castShadow = true;
  g.add(seat);

  const back = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.44, 0.1), mats.furnitureTeal);
  back.position.set(0, 0.72, -0.22);
  back.castShadow = true;
  g.add(back);

  for (const lx of [-0.85, 0.85]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.42), mats.furnitureMetal);
    leg.position.set(lx, 0.21, 0);
    g.add(leg);
  }
  return g;
}
