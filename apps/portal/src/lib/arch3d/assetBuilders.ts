/**
 * Procedural Three.js builders for the CarePath hospital furniture & medical equipment library.
 * Every asset is built to metric catalog dimensions with realistic clinical proportions.
 */

import * as THREE from "three";
import type { HospitalMaterialSet } from "../pbrMaterials.ts";
import type { FurnitureAssetId } from "./types.ts";

function addBox(
  g: THREE.Group,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  castShadow = true
) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = castShadow;
  m.receiveShadow = true;
  g.add(m);
  return m;
}

function addCyl(
  g: THREE.Group,
  rt: number,
  rb: number,
  h: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  segs = 12,
  castShadow = true
) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, segs), mat);
  m.position.set(x, y, z);
  m.castShadow = castShadow;
  m.receiveShadow = true;
  g.add(m);
  return m;
}

function addCasters(g: THREE.Group, halfW: number, halfD: number, mats: HospitalMaterialSet) {
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addCyl(g, 0.045, 0.045, 0.05, mats.rubberDark, sx * halfW, 0.045, sz * halfD, 8, false);
    }
  }
}

export function buildFurnitureAsset(
  assetId: FurnitureAssetId,
  mats: HospitalMaterialSet
): THREE.Group {
  const g = new THREE.Group();

  switch (assetId) {
    case "hospital_bed":
    case "adjustable_bed": {
      const isIcu = assetId === "adjustable_bed";
      const bw = isIcu ? 1.14 : 1.04;
      const bd = isIcu ? 2.16 : 2.04;
      addCasters(g, bw * 0.4, bd * 0.4, mats);
      addBox(g, bw * 0.9, 0.14, bd * 0.88, mats.furnitureMetal, 0, 0.28, 0);
      addBox(g, bw * 0.92, 0.18, bd * 0.92, mats.furnitureLinen, 0, 0.46, 0);
      addBox(g, bw * 0.94, 0.2, bd * 0.58, isIcu ? mats.furnitureBlue : mats.furnitureTeal, 0, 0.48, bd * 0.16);
      // Raised headrest pillow
      const pillow = addBox(g, bw * 0.64, 0.12, 0.36, mats.furnitureWhite, 0, 0.6, -bd * 0.34, false);
      pillow.rotation.x = 0.18;
      // Headboard & footboard
      addBox(g, bw, 0.78, 0.08, isIcu ? mats.furnitureCharcoal : mats.furnitureSlate, 0, 0.52, -bd * 0.47);
      addBox(g, bw, 0.46, 0.07, mats.furnitureSlate, 0, 0.4, bd * 0.47);
      // Side rails
      for (const sx of [-1, 1]) {
        addBox(g, 0.04, 0.22, bd * 0.44, mats.stainlessSteel, sx * (bw * 0.51), 0.62, -bd * 0.06, false);
      }
      break;
    }

    case "bedside_table":
      addCasters(g, 0.19, 0.18, mats);
      addBox(g, 0.5, 0.68, 0.46, mats.furnitureWhite, 0, 0.42, 0);
      addBox(g, 0.52, 0.04, 0.48, mats.furnitureWood, 0, 0.77, 0);
      for (const dy of [0.58, 0.36]) {
        addBox(g, 0.42, 0.025, 0.025, mats.stainlessSteel, 0, dy, 0.24, false);
      }
      break;

    case "patient_chair":
      addBox(g, 0.66, 0.16, 0.64, mats.furnitureTeal, 0, 0.38, 0.04);
      const back = addBox(g, 0.66, 0.64, 0.14, mats.furnitureTeal, 0, 0.7, -0.26);
      back.rotation.x = -0.18;
      for (const sx of [-1, 1]) {
        addBox(g, 0.09, 0.46, 0.62, mats.furnitureSlate, sx * 0.34, 0.36, 0.02);
      }
      break;

    case "visitor_chair":
    case "waiting_chair": {
      const mat = assetId === "waiting_chair" ? mats.furnitureBlue : mats.furnitureTeal;
      addBox(g, 0.48, 0.08, 0.48, mat, 0, 0.44, 0);
      addBox(g, 0.48, 0.38, 0.07, mat, 0, 0.65, -0.2);
      for (const sx of [-0.2, 0.2]) {
        for (const sz of [-0.2, 0.2]) {
          addCyl(g, 0.02, 0.02, 0.42, mats.stainlessSteel, sx, 0.21, sz, 6, false);
        }
      }
      break;
    }

    case "overbed_table":
      addBox(g, 0.74, 0.05, 0.42, mats.furnitureMetal, 0, 0.06, 0, false);
      addCyl(g, 0.03, 0.035, 0.72, mats.stainlessSteel, -0.32, 0.42, 0);
      addBox(g, 0.8, 0.04, 0.4, mats.furnitureWood, 0.02, 0.76, 0);
      break;

    case "ward_cabinet":
    case "storage_cupboard": {
      const w = assetId === "ward_cabinet" ? 1.18 : 0.94;
      const h = assetId === "ward_cabinet" ? 1.82 : 1.62;
      addBox(g, w, h, 0.46, mats.furnitureWhite, 0, h / 2, 0);
      addBox(g, w + 0.02, 0.06, 0.48, mats.wallCap, 0, h + 0.02, 0);
      addBox(g, 0.015, h * 0.82, 0.02, mats.furnitureSlate, 0, h * 0.5, 0.24, false);
      addBox(g, 0.03, 0.22, 0.03, mats.stainlessSteel, -0.08, h * 0.52, 0.245, false);
      addBox(g, 0.03, 0.22, 0.03, mats.stainlessSteel, 0.08, h * 0.52, 0.245, false);
      break;
    }

    case "privacy_screen":
      for (let i = -1; i <= 1; i++) {
        const panel = addBox(g, 0.52, 1.56, 0.04, mats.furnitureLinen, i * 0.5, 0.88, i === 0 ? 0 : 0.06);
        panel.rotation.y = i * 0.22;
        addBox(g, 0.54, 0.04, 0.05, mats.stainlessSteel, i * 0.5, 1.66, i === 0 ? 0 : 0.06, false);
      }
      addBox(g, 1.5, 0.04, 0.24, mats.stainlessSteel, 0, 0.06, 0, false);
      break;

    case "iv_stand":
      addCyl(g, 0.22, 0.24, 0.06, mats.furnitureMetal, 0, 0.06, 0, 10, false);
      addCyl(g, 0.02, 0.024, 1.72, mats.stainlessSteel, 0, 0.94, 0, 8);
      addBox(g, 0.34, 0.025, 0.025, mats.stainlessSteel, 0, 1.78, 0, false);
      // Fluid bag
      addBox(g, 0.1, 0.2, 0.06, mats.doorLeafAccessible, -0.13, 1.62, 0, false);
      addBox(g, 0.1, 0.18, 0.06, mats.medicalPlastic, 0.13, 1.64, 0, false);
      break;

    case "patient_monitor":
      addCasters(g, 0.18, 0.16, mats);
      addCyl(g, 0.025, 0.03, 1.12, mats.stainlessSteel, 0, 0.62, 0, 8);
      addBox(g, 0.42, 0.3, 0.12, mats.furnitureCharcoal, 0, 1.26, 0);
      addBox(g, 0.36, 0.22, 0.02, mats.screenGlow, 0, 1.27, 0.065, false);
      break;

    case "ecg_machine":
      addCasters(g, 0.22, 0.24, mats);
      addBox(g, 0.48, 0.88, 0.52, mats.medicalPlastic, 0, 0.5, 0);
      addBox(g, 0.42, 0.12, 0.32, mats.furnitureWhite, 0, 0.99, 0.02);
      addBox(g, 0.32, 0.2, 0.03, mats.screenGlow, 0, 1.12, -0.16, false);
      break;

    case "ventilator":
      addCasters(g, 0.22, 0.24, mats);
      addBox(g, 0.5, 1.05, 0.54, mats.medicalPlastic, 0, 0.58, 0);
      addBox(g, 0.48, 0.22, 0.38, mats.furnitureWhite, 0, 1.18, 0);
      addBox(g, 0.36, 0.24, 0.04, mats.screenGlow, 0, 1.38, 0.16, false);
      addCyl(g, 0.025, 0.025, 0.52, mats.doorLeafAccessible, 0.26, 1.18, 0, 8, false);
      break;

    case "infusion_pump":
      addCyl(g, 0.2, 0.22, 0.06, mats.furnitureMetal, 0, 0.06, 0, 10, false);
      addCyl(g, 0.022, 0.026, 1.38, mats.stainlessSteel, 0, 0.76, 0, 8);
      for (const py of [0.95, 1.14, 1.33]) {
        addBox(g, 0.26, 0.14, 0.18, mats.medicalPlastic, 0, py, 0.06);
        addBox(g, 0.12, 0.07, 0.02, mats.screenGlow, -0.04, py, 0.155, false);
      }
      break;

    case "oxygen_cylinder":
      addCyl(g, 0.12, 0.14, 0.12, mats.furnitureCharcoal, 0, 0.06, 0, 10, false);
      addCyl(g, 0.1, 0.1, 1.02, mats.doorLeafAccessible, 0, 0.62, 0, 12);
      addCyl(g, 0.045, 0.045, 0.14, mats.stainlessSteel, 0, 1.18, 0, 8, false);
      break;

    case "wheelchair":
      addBox(g, 0.5, 0.06, 0.46, mats.furnitureCharcoal, 0, 0.46, 0);
      addBox(g, 0.5, 0.44, 0.05, mats.furnitureCharcoal, 0, 0.7, -0.22);
      for (const sx of [-1, 1]) {
        const wheel = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28, 0.28, 0.05, 16),
          mats.rubberDark
        );
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(sx * 0.29, 0.28, -0.05);
        wheel.castShadow = true;
        g.add(wheel);
        addCyl(g, 0.08, 0.08, 0.04, mats.rubberDark, sx * 0.22, 0.08, 0.28, 10, false);
      }
      break;

    case "stretcher":
      addCasters(g, 0.3, 0.85, mats);
      addBox(g, 0.72, 0.1, 1.98, mats.stainlessSteel, 0, 0.56, 0);
      addBox(g, 0.7, 0.12, 1.94, mats.furnitureCharcoal, 0, 0.66, 0);
      addBox(g, 0.62, 0.08, 0.3, mats.furnitureWhite, 0, 0.75, -0.74, false);
      for (const sx of [-0.37, 0.37]) {
        addBox(g, 0.04, 0.22, 1.32, mats.stainlessSteel, sx, 0.76, 0, false);
      }
      addCyl(g, 0.035, 0.035, 0.46, mats.furnitureMetal, -0.22, 0.32, -0.5, 8);
      addCyl(g, 0.035, 0.035, 0.46, mats.furnitureMetal, 0.22, 0.32, 0.5, 8);
      break;

    case "exam_table": {
      addBox(g, 0.68, 0.56, 1.54, mats.furnitureWhite, 0, 0.28, 0.04);
      addBox(g, 0.74, 0.12, 1.9, mats.furnitureTeal, 0, 0.62, 0);
      const headrest = addBox(g, 0.72, 0.1, 0.48, mats.furnitureTeal, 0, 0.78, -0.7);
      headrest.rotation.x = 0.45;
      addBox(g, 0.34, 0.22, 0.26, mats.stainlessSteel, 0.22, 0.11, 0.78, false);
      break;
    }

    case "ultrasound_machine":
      addCasters(g, 0.26, 0.34, mats);
      addBox(g, 0.56, 0.92, 0.72, mats.medicalPlastic, 0, 0.52, 0);
      addBox(g, 0.54, 0.08, 0.44, mats.furnitureCharcoal, 0, 1.02, 0.16);
      addBox(g, 0.46, 0.3, 0.05, mats.screenGlow, 0, 1.3, -0.06, false);
      break;

    case "medical_cart":
    case "defibrillator_cart": {
      const isCrash = assetId === "defibrillator_cart";
      addCasters(g, 0.32, 0.22, mats);
      addBox(g, 0.74, 0.88, 0.5, isCrash ? mats.emergencyRed : mats.medicalPlastic, 0, 0.52, 0);
      addBox(g, 0.78, 0.05, 0.54, mats.furnitureWhite, 0, 0.98, 0);
      for (const dy of [0.32, 0.5, 0.68, 0.84]) {
        addBox(g, 0.64, 0.03, 0.03, mats.stainlessSteel, 0, dy, 0.26, false);
      }
      if (isCrash) {
        addBox(g, 0.34, 0.2, 0.22, mats.furnitureCharcoal, -0.14, 1.1, 0);
        addBox(g, 0.26, 0.12, 0.02, mats.screenGlow, -0.14, 1.1, 0.115, false);
      }
      break;
    }

    case "instrument_trolley":
      addCasters(g, 0.36, 0.2, mats);
      addBox(g, 0.8, 0.04, 0.48, mats.stainlessSteel, 0, 0.36, 0);
      addBox(g, 0.8, 0.04, 0.48, mats.stainlessSteel, 0, 0.86, 0);
      for (const sx of [-0.38, 0.38]) {
        for (const sz of [-0.22, 0.22]) {
          addCyl(g, 0.018, 0.018, 0.84, mats.stainlessSteel, sx, 0.46, sz, 6, false);
        }
      }
      break;

    case "reception_desk":
    case "nurse_station": {
      const w = assetId === "nurse_station" ? 2.75 : 2.55;
      addBox(g, w, 0.96, 0.76, mats.furnitureWhite, 0, 0.48, 0);
      addBox(g, w + 0.03, 0.54, 0.06, mats.wainscot, 0, 0.36, 0.39, false);
      addBox(g, w + 0.12, 0.09, 0.9, mats.furnitureWood, 0, 0.99, 0);
      if (assetId === "nurse_station") {
        addBox(g, w * 0.65, 0.26, 0.04, mats.windowGlass, 0, 1.16, 0.32, false);
      }
      break;
    }

    case "office_desk":
      addBox(g, 1.44, 0.05, 0.7, mats.furnitureWood, 0, 0.73, 0);
      addBox(g, 0.08, 0.71, 0.64, mats.furnitureWhite, -0.66, 0.355, 0);
      addBox(g, 0.38, 0.71, 0.64, mats.furnitureWhite, 0.51, 0.355, 0);
      break;

    case "computer_monitor":
      addBox(g, 0.2, 0.02, 0.16, mats.furnitureCharcoal, 0, 0.01, 0, false);
      addBox(g, 0.05, 0.16, 0.04, mats.furnitureCharcoal, 0, 0.09, -0.02, false);
      addBox(g, 0.54, 0.32, 0.04, mats.furnitureCharcoal, 0, 0.28, 0, false);
      addBox(g, 0.5, 0.28, 0.01, mats.screenGlow, 0, 0.28, 0.024, false);
      break;

    case "office_chair":
      addCyl(g, 0.24, 0.26, 0.06, mats.furnitureCharcoal, 0, 0.08, 0, 8, false);
      addCyl(g, 0.03, 0.03, 0.36, mats.stainlessSteel, 0, 0.26, 0, 8, false);
      addBox(g, 0.5, 0.08, 0.48, mats.furnitureCharcoal, 0, 0.46, 0);
      addBox(g, 0.48, 0.48, 0.07, mats.furnitureCharcoal, 0, 0.72, -0.2);
      break;

    case "waiting_bench":
      addBox(g, 2.02, 0.12, 0.52, mats.furnitureSlate, 0, 0.44, 0);
      addBox(g, 2.02, 0.4, 0.09, mats.furnitureTeal, 0, 0.68, -0.22);
      for (const lx of [-0.82, 0, 0.82]) {
        addBox(g, 0.06, 0.4, 0.44, mats.furnitureMetal, lx, 0.2, 0);
      }
      break;

    case "sofa":
      addBox(g, 1.88, 0.28, 0.78, mats.furnitureBlue, 0, 0.24, 0);
      addBox(g, 1.88, 0.46, 0.16, mats.furnitureBlue, 0, 0.58, -0.32);
      for (const sx of [-0.86, 0.86]) {
        addBox(g, 0.16, 0.42, 0.78, mats.furnitureSlate, sx, 0.42, 0);
      }
      break;

    case "coffee_table":
      addBox(g, 1.0, 0.06, 0.56, mats.furnitureWood, 0, 0.42, 0);
      for (const sx of [-0.42, 0.42]) {
        for (const sz of [-0.2, 0.2]) {
          addCyl(g, 0.025, 0.025, 0.4, mats.furnitureMetal, sx, 0.2, sz, 6, false);
        }
      }
      break;

    case "water_dispenser":
      addBox(g, 0.36, 0.88, 0.36, mats.furnitureWhite, 0, 0.44, 0);
      addCyl(g, 0.13, 0.13, 0.34, mats.windowGlass, 0, 1.04, 0, 12, false);
      break;

    case "info_kiosk":
      addBox(g, 0.58, 0.06, 0.44, mats.furnitureCharcoal, 0, 0.03, 0);
      addBox(g, 0.48, 1.48, 0.14, mats.furnitureWhite, 0, 0.8, 0);
      addBox(g, 0.4, 0.72, 0.02, mats.screenGlow, 0, 1.12, 0.08, false);
      break;

    case "toilet":
      addBox(g, 0.42, 0.4, 0.2, mats.ceramicWhite, 0, 0.58, -0.22);
      addCyl(g, 0.2, 0.16, 0.4, mats.ceramicWhite, 0, 0.2, 0.06, 12);
      break;

    case "washbasin":
      addBox(g, 0.56, 0.14, 0.44, mats.ceramicWhite, 0, 0.78, 0);
      addCyl(g, 0.08, 0.1, 0.74, mats.ceramicWhite, 0, 0.37, -0.06, 10);
      addCyl(g, 0.02, 0.02, 0.18, mats.stainlessSteel, 0, 0.92, -0.14, 6, false);
      break;

    case "mirror":
      addBox(g, 0.64, 0.82, 0.03, mats.mirrorSurface, 0, 0.41, 0, false);
      break;

    case "grab_bar":
      addBox(g, 0.72, 0.04, 0.08, mats.stainlessSteel, 0, 0, 0, false);
      break;

    case "bathroom_partition":
      addBox(g, 0.07, 1.72, 1.54, mats.furnitureSlate, 0, 0.96, 0);
      break;

    case "potted_plant": {
      addCyl(g, 0.24, 0.18, 0.38, mats.plantPot, 0, 0.19, 0, 12);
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
      break;
    }

    case "waste_bin":
      addCyl(g, 0.16, 0.13, 0.54, mats.furnitureSlate, 0, 0.27, 0, 10);
      addCyl(g, 0.165, 0.165, 0.05, mats.furnitureTeal, 0, 0.56, 0, 10, false);
      break;

    case "wall_sign":
      addBox(g, 0.6, 0.26, 0.04, mats.wainscot, 0, 0.13, 0, false);
      break;

    case "notice_board":
      addBox(g, 1.15, 0.85, 0.05, mats.furnitureWood, 0, 0.42, 0, false);
      addBox(g, 1.04, 0.72, 0.02, mats.furnitureLinen, 0, 0.42, 0.03, false);
      break;
  }

  return g;
}
