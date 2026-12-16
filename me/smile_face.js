// Face for character.glb in three.js: fades the face texture neutral -> closed smile -> some teeth -> full grin,
// following the GLB's "Smile" morph weight, and lays 2D face layers over it, each shown by the morph weight of the
// same name: Tongue (face_4.png, TauntNana* clips), Blink (face_5), Scared (face_6), Determined (face_7), Ouch (face_8),
// Wink (face_9). Clips such as Crash, Celebrate or BoostJump animate those weights themselves.
// To blink over any other clip, call smile.blink() (e.g. every few seconds): three.js averages two clips that both
// animate the face, so a Blink clip played over another face clip would only half close the eyes. Likewise
// smile.setLayer('Scared', 1) shows a face from game code (it wins over the clip while it is set; set it back to 0).
//
//   const gltf = await new GLTFLoader().loadAsync('character.glb');
//   const smile = setupSmileFace(gltf.scene, ['face_1.png', 'face_2.png', 'face_3.png'], FACE_LAYERS);
//   // each frame, after mixer.update(dt):
//   smile.update();             // or smile.set(0..1) to drive the smile yourself
import * as THREE from 'three';

export const FACE_LAYERS = { Tongue: 'face_4.webp', Blink: 'face_5.webp', Scared: 'face_6.webp',
  Determined: 'face_7.webp', Ouch: 'face_8.webp', Wink: 'face_9.webp' };

export function setupSmileFace(root, faceUrls, layerUrls = {}) {
  let head = null;
  root.traverse((o) => { if (o.isMesh && o.material && o.material.name === 'M_face') head = o; });
  if (!head) throw new Error('setupSmileFace: no mesh with material "M_face" in this model');
  if (faceUrls.length !== 3) throw new Error('setupSmileFace: need 3 face images (stages 1..3)');

  const mat = head.material;
  const base = mat.map;
  const loader = new THREE.TextureLoader();
  const textureLoads = [];
  const tex = (url) => {
    let resolveLoad, rejectLoad;
    textureLoads.push(new Promise((resolve, reject) => {
      resolveLoad = resolve;
      rejectLoad = reject;
    }));
    const t = loader.load(url, resolveLoad, undefined, rejectLoad);
    t.flipY = false;                       // glTF UV convention, same as the embedded face
    t.colorSpace = THREE.SRGBColorSpace;
    t.channel = base.channel;              // same UV set as the neutral face
    return t;
  };
  const names = Object.keys(layerUrls);
  const uniforms = {
    uSmile: { value: 0 }, uFace1: { value: tex(faceUrls[0]) }, uFace2: { value: tex(faceUrls[1]) },
    uFace3: { value: tex(faceUrls[2]) },
    uAmt: { value: new Array(Math.max(names.length, 1)).fill(0) },
  };
  names.forEach((n, i) => { uniforms['uL' + i] = { value: tex(layerUrls[n]) }; });

  // layers are baked as whole faces, so each is applied only where it differs from the neutral face (mouth, lids, brows)
  const decl = names.map((n, i) => `uniform sampler2D uL${i};`).join('\n');
  const apply = names.map((n, i) => `
          { vec4 l = texture2D( uL${i}, vMapUv );
            face = mix( face, l, uAmt[${i}] * clamp( length( l.rgb - base.rgb ) * 12.0, 0.0, 1.0 ) ); }`).join('');
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = `uniform float uSmile;\nuniform float uAmt[${uniforms.uAmt.value.length}];\n` +
      `uniform sampler2D uFace1, uFace2, uFace3;\n${decl}\n` +
      shader.fragmentShader.replace('#include <map_fragment>', /* glsl */`
        #ifdef USE_MAP
          float s = uSmile * 3.0;
          vec4 base = texture2D( map, vMapUv );
          vec4 face = base;
          face = mix( face, texture2D( uFace1, vMapUv ), clamp( s, 0.0, 1.0 ) );
          face = mix( face, texture2D( uFace2, vMapUv ), clamp( s - 1.0, 0.0, 1.0 ) );
          face = mix( face, texture2D( uFace3, vMapUv ), clamp( s - 2.0, 0.0, 1.0 ) );${apply}
          diffuseColor *= face;
        #endif`);
  };
  mat.customProgramCacheKey = () => 'smile-face-' + names.join(',');
  mat.needsUpdate = true;

  const dict = head.morphTargetDictionary || {};
  const own = {};                           // weights set from game code
  let blinkAt = -1;                         // time of the last smile.blink(), ms
  const BLINK_MS = 250;
  const clamp01 = (v) => Math.min(Math.max(v, 0), 1);
  return {
    head,
    layers: names,
    ready: Promise.allSettled(textureLoads).then((results) => {
      if (results.some((result) => result.status === 'rejected')) throw new Error('One or more face textures could not be loaded');
    }),
    update() {
      if (dict.Smile !== undefined) uniforms.uSmile.value = head.morphTargetInfluences[dict.Smile];
      const t = (performance.now() - blinkAt) / BLINK_MS;       // 0..1 through a blink: shut fast, open slower
      const blink = t >= 0 && t < 1 ? (t < 0.3 ? t / 0.3 : t < 0.45 ? 1 : 1 - (t - 0.45) / 0.55) : 0;
      names.forEach((n, i) => {
        const m = dict[n] !== undefined ? head.morphTargetInfluences[dict[n]] : 0;
        uniforms.uAmt.value[i] = Math.max(m, own[n] || 0, n === 'Blink' ? blink : 0);
      });
    },
    setLayer(n, v) { own[n] = clamp01(v); },
    setTongue(v) { own.Tongue = clamp01(v); },
    setBlink(v) { own.Blink = clamp01(v); },
    blink() { blinkAt = performance.now(); },
    set(v) { uniforms.uSmile.value = clamp01(v); },
  };
}
