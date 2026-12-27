import * as THREE from 'three';

/**
 * Merges a list of `{ geometry, color, matrix }` parts into one indexed/non-indexed
 * BufferGeometry with vertex colors so an entire multi-part landmark renders in 1 draw call.
 */
export function mergeColoredParts(parts) {
  let totalVerts = 0;
  const baked = parts.map(({ geometry, color, matrix }) => {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (matrix) {
      g.applyMatrix4(matrix);
    }
    const count = g.attributes.position.count;
    totalVerts += count;
    const c = color instanceof THREE.Color ? color : new THREE.Color(color);
    return { g, count, c };
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const { g, count, c } of baked) {
    positions.set(g.attributes.position.array, offset * 3);
    normals.set(g.attributes.normal.array, offset * 3);
    for (let i = 0; i < count; i++) {
      const idx = (offset + i) * 3;
      colors[idx] = c.r;
      colors[idx + 1] = c.g;
      colors[idx + 2] = c.b;
    }
    offset += count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return out;
}

export function makeTransform({ pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
  m.compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    q,
    new THREE.Vector3(scale[0], scale[1], scale[2])
  );
  return m;
}
