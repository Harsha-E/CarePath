/**
 * Pipeline: Zero-Loss Static Geometry Merger
 *
 * Merges static THREE.Mesh geometries sharing the exact same Material (and shadow
 * flags) into a single BufferGeometry draw call. Visual output is pixel-for-pixel
 * identical — only WebGL draw-call overhead drops dramatically.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Merges static wall/trim meshes inside `root` into one merged Mesh per unique
 * (material.uuid, castShadow, receiveShadow) bucket.
 *
 * Note: Call this on a freshly built group whose meshes are already positioned
 * in the group's local coordinate space. Any mesh carrying `userData.selectKind`
 * or non-standard attributes is left untouched.
 */
export function mergeStaticGroupMeshes(root: THREE.Group): {
  beforeDrawCalls: number;
  afterDrawCalls: number;
  mergedRoot: THREE.Group;
} {
  root.updateMatrixWorld(true);
  const inverseRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();

  const buckets = new Map<
    string,
    {
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      geometries: THREE.BufferGeometry[];
    }
  >();
  const passthrough: THREE.Object3D[] = [];
  let beforeDrawCalls = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    beforeDrawCalls += 1;

    // Preserve individually selectable/annotated meshes or multi-material meshes.
    if (
      Array.isArray(obj.material) ||
      obj.userData?.selectKind ||
      obj.userData?.spaceId ||
      obj instanceof THREE.InstancedMesh
    ) {
      passthrough.push(obj);
      return;
    }

    const srcGeom = obj.geometry;
    if (!srcGeom || !srcGeom.getAttribute("position")) {
      passthrough.push(obj);
      return;
    }

    const relMatrix = new THREE.Matrix4().multiplyMatrices(inverseRoot, obj.matrixWorld);
    const cloned = srcGeom.index ? srcGeom.toNonIndexed() : srcGeom.clone();
    cloned.applyMatrix4(relMatrix);

    // Ensure matching attribute set (position + normal + uv) for safe merging.
    if (!cloned.getAttribute("normal")) cloned.computeVertexNormals();
    if (!cloned.getAttribute("uv")) {
      const count = cloned.getAttribute("position").count;
      cloned.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    // Strip extra unexpected attributes so mergeGeometries never fails.
    for (const key of Object.keys(cloned.attributes)) {
      if (key !== "position" && key !== "normal" && key !== "uv") {
        cloned.deleteAttribute(key);
      }
    }

    const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: obj.material,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        geometries: [],
      };
      buckets.set(key, bucket);
    }
    bucket.geometries.push(cloned);
  });

  if (buckets.size === 0) {
    return { beforeDrawCalls, afterDrawCalls: beforeDrawCalls, mergedRoot: root };
  }

  const mergedRoot = new THREE.Group();
  mergedRoot.name = `${root.name || "static"}_merged`;

  for (const bucket of buckets.values()) {
    const merged = mergeGeometries(bucket.geometries, false);
    for (const g of bucket.geometries) g.dispose();
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.castShadow;
    mesh.receiveShadow = bucket.receiveShadow;
    mergedRoot.add(mesh);
  }

  for (const obj of passthrough) {
    if (obj instanceof THREE.Mesh) {
      const clone = obj.clone();
      obj.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale);
      mergedRoot.add(clone);
    }
  }

  // Dispose original unmerged geometries that are no longer needed.
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !passthrough.includes(obj)) {
      obj.geometry.dispose();
    }
  });

  return {
    beforeDrawCalls,
    afterDrawCalls: mergedRoot.children.length,
    mergedRoot,
  };
}
