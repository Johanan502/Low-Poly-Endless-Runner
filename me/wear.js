// Clothes for character.glb in three.js: show/hide each garment and the skin patch under it.
// The skin under a worn garment is hidden so it can't poke through when the character animates.
//
//   setWear(gltf.scene, { shirt: true, pants: true, shoes: false });
export function setWear(root, wear) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    for (const k of Object.keys(wear)) {
      if (o.material.name === 'M_' + k) o.visible = !!wear[k];        // the garment
      if (o.material.name === 'M_body_' + k) o.visible = !wear[k];    // the skin it covers
    }
  });
}
