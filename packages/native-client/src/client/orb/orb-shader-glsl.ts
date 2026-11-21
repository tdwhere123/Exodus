// GLSL ES 1.00 so the same program compiles on both WebGL1 and WebGL2 contexts.

export const ORB_VERTEX_SHADER = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

// Matte Impressionist oil-painted weather sphere: unified diagonal (~22 deg) wet-on-wet brushwork,
// multi-dome cauliflower cumulus clusters with sunlit linen-apricot crests and cool luminous shadows,
// tactile impasto ridge shading, and diffuse-only matte sphere volume (zero gloss or bright rim).
export const ORB_FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;
uniform vec4 u_seed;      // xy: phases, zw: noise-space offset
uniform vec3 u_skyTop;
uniform vec3 u_skyMid;
uniform vec3 u_skyWarm;
uniform vec3 u_skyHorizon;
uniform vec3 u_mist;
uniform vec3 u_fog;
uniform vec4 u_fx;        // breeze wind ribbons, sunbreak rays, rain threads, overcast
uniform vec4 u_tone;      // desaturate, parchment veil, warm crests, cloud lift
uniform vec2 u_motion;    // cloud flow speed, detail (0 compact .. 1 rich)
uniform float u_think;    // thinking inward pearl-mist vortex + inner luminescence pulse

const vec3 LINEN = vec3(0.980, 0.949, 0.902);
const vec3 WARM_CREAM = vec3(0.965, 0.892, 0.790);
const vec3 HONEY_GOLD = vec3(0.984, 0.882, 0.678);
const vec3 PEARL_CELADON = vec3(0.847, 0.914, 0.871);
const vec3 RAIN_THREAD = vec3(0.962, 0.955, 0.938);

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

const mat2 OCTAVE = mat2(1.88, 0.42, -0.42, 1.88);

float fbm(vec2 p, float octaves) {
  float sum = 0.0;
  float amp = 0.5;
  float norm = 0.0;
  for (int i = 0; i < 4; i++) {
    if (float(i) >= octaves) break;
    sum += amp * noise(p);
    norm += amp;
    p = OCTAVE * p + vec2(2.9, 1.7);
    amp *= 0.5;
  }
  return sum / norm;
}

// Soft billow fBM creates rounded cauliflower cumulus lobes rather than flat stripes.
float billowFbm(vec2 p, float octaves) {
  float sum = 0.0;
  float amp = 0.52;
  float norm = 0.0;
  for (int i = 0; i < 3; i++) {
    if (float(i) >= octaves) break;
    float n = 1.0 - abs(noise(p) * 2.0 - 1.0);
    sum += amp * n * n;
    norm += amp;
    p = OCTAVE * p + vec2(1.9, 3.3);
    amp *= 0.48;
  }
  return sum / norm;
}

float brushField(vec2 p, float along, float across, float octaves) {
  return fbm(vec2(p.x * along, p.y * across), octaves);
}

float impastoRelief(vec2 sc, float flow, float octaves) {
  vec2 s1 = vec2(sc.x * 0.98 + sc.y * 0.18, -sc.x * 0.18 + sc.y * 0.98);
  vec2 s2 = vec2(sc.x * 0.94 - sc.y * 0.32, sc.x * 0.32 + sc.y * 0.94);
  float d1 = brushField(s1 * 1.4 + u_seed.zw + vec2(-flow * 0.16, 0.0), 1.45, 4.1, octaves);
  float d2 = brushField(s2 * 2.1 + u_seed.wz + vec2(flow * 0.10, 4.2), 1.85, 5.4, octaves);
  return d1 * 0.58 + d2 * 0.42;
}

// Organic multi-dome cumulus cluster nestled diagonally in the lower-right / lower-middle sky,
// leaving generous open sky at upper-left so the orb never looks like a uniform striped belt.
float cumulusCluster(vec2 d, float lift, float flow, float morph, float salt, float octaves) {
  vec2 drift = d + vec2(-flow, morph * 0.16) + u_seed.zw + salt;
  // Three soft sculptural lobes forming an asymmetric billowing cumulus crown.
  float domeR = exp(-dot((d - vec2(0.34, -0.14 + lift)) * vec2(1.12, 1.75), (d - vec2(0.34, -0.14 + lift)) * vec2(1.12, 1.75)));
  float domeC = exp(-dot((d - vec2(-0.12, -0.30 + lift)) * vec2(1.22, 1.85), (d - vec2(-0.12, -0.30 + lift)) * vec2(1.22, 1.85)));
  float domeL = exp(-dot((d - vec2(-0.62, -0.38 + lift)) * vec2(1.30, 1.90), (d - vec2(-0.62, -0.38 + lift)) * vec2(1.30, 1.90)));
  float envelope = max(domeR * 1.04, max(domeC * 0.94, domeL * 0.80));
  // Soft misty shelf beneath the domes so lower-right feels softly anchored without a hard cut.
  float shelf = smoothstep(0.10 + lift, -0.66 + lift, d.y) * (0.50 + 0.16 * smoothstep(-0.6, 0.6, d.x));
  float puffs = billowFbm(drift * vec2(1.75, 2.05) + vec2(0.0, morph * 0.22), min(3.0, octaves));
  float wisps = fbm(drift * vec2(1.4, 2.6) - vec2(flow * 0.3, 0.0), octaves);
  return max(envelope, shelf) + (puffs * 0.58 + wisps * 0.42 - 0.52) * 0.70 - 0.42;
}

// Delicate silvery-linen dry-brush rain threads slanting steadily from upper-right to lower-left.
float rainThreads(vec2 p, float t, float columns, float speed, float salt) {
  vec2 rp = vec2(p.x * 0.89 + p.y * 0.45, -p.x * 0.45 + p.y * 0.89);
  float cx = rp.x * columns;
  float id = floor(cx);
  float rnd = hash(vec2(id, salt));
  float fall = fract(rp.y * 0.56 + t * speed * (0.82 + rnd * 0.34) + rnd * 13.0);
  float streak = smoothstep(0.0, 0.08, fall) * (1.0 - smoothstep(0.38, 0.72, fall));
  float px = columns * 2.05 / u_res.x;
  float line = 1.0 - smoothstep(0.0, max(px * 1.15, 0.105), abs(fract(cx) - 0.5));
  float dry = smoothstep(0.10, 0.48, noise(vec2(id * 3.9, rp.y * 9.0 + rnd * 9.0)));
  return streak * line * dry * step(0.18, rnd);
}

void main() {
  vec2 p = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  float r = length(p);
  float aa = 2.4 / u_res.x;
  float alpha = 1.0 - smoothstep(1.0 - aa, 1.0, r);
  if (alpha <= 0.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float z = sqrt(max(1.0 - r * r, 0.0));
  vec3 n = vec3(p, z);
  float t = u_time;
  float detail = u_motion.y;
  float octaves = mix(2.0, 4.0, detail);
  float flow = u_motion.x * t;
  float morph = u_motion.x > 0.0 ? sin(t * 0.52 + u_seed.x) * 0.24 : 0.0;

  // Spherical surface wrap aligned to a calm ~22 deg upward-right painterly sweep.
  vec2 q = p / (0.64 + 0.36 * z);
  vec2 diag = vec2(q.x * 0.927 + q.y * 0.375, -q.x * 0.375 + q.y * 0.927);
  float warp = (fbm(diag * 1.05 + u_seed.zw, max(2.0, octaves - 1.0)) - 0.5) * 0.22;
  vec2 c = vec2(diag.x + warp * 0.32, diag.y + 0.06 * sin(diag.x * 1.35 + u_seed.x) + warp);

  float tilt = (noise(q * 1.2 + u_seed.wz) - 0.5) * 0.52;
  float ct = cos(tilt);
  float st = sin(tilt);
  vec2 sc = vec2(ct * c.x - st * c.y, st * c.x + ct * c.y);

  float broad = brushField(sc + u_seed.zw + vec2(-flow * 0.20, 0.0), 1.32, 3.4, octaves);
  float imp = impastoRelief(sc, flow, octaves);
  float impLight = impastoRelief(sc + vec2(-0.042, 0.052), flow, octaves);

  // Unified Monet sky with generous luminous zenith and warm rose-apricot atmospheric glow.
  float skyH = c.y + (broad - 0.5) * 0.30;
  vec3 sky = mix(u_skyHorizon, u_skyMid, smoothstep(-0.82, 0.06, skyH));
  sky = mix(sky, u_skyTop, smoothstep(0.08, 0.92, skyH));

  float warmBloom = exp(-dot(p - vec2(-0.32, 0.34), p - vec2(-0.32, 0.34)) * 1.3);
  float warmDabs = smoothstep(0.44, 0.84, broad) * smoothstep(-0.35, 0.55, c.y);
  sky = mix(sky, u_skyWarm, clamp(warmBloom * 0.40 + warmDabs * 0.26, 0.0, 0.58));
  sky = mix(sky, u_skyTop, smoothstep(0.60, 0.88, imp) * 0.20);
  sky = mix(sky, LINEN, smoothstep(0.64, 0.92, broad) * 0.14);

  // Rain overcast shifts sky toward moody celadon-slate without muddying into brown.
  float skyLum = dot(sky, vec3(0.299, 0.587, 0.114));
  vec3 rainSky = mix(vec3(skyLum), sky, 0.56) * vec3(0.84, 0.89, 0.94) + vec3(0.01, 0.03, 0.05);
  sky = mix(sky, rainSky, u_fx.w * 0.72);

  // Sculptural billowing cumulus cluster + soft misty foreground cradle + airy upper cirrus.
  float lift = u_tone.w;
  float mainField = cumulusCluster(c, lift, flow, morph, 0.0, octaves);
  float mainCover = smoothstep(-0.12, 0.28, mainField);

  // Soft lower-right atmospheric fold so the bottom melts gently into cool painterly mist.
  float foldField = cumulusCluster(c + vec2(0.28, 0.42), lift * 0.5, flow * 0.7, -morph, 4.3, octaves);
  float foldCover = smoothstep(-0.08, 0.26, foldField) * 0.56;

  float cirrusField = fbm((c - vec2(flow * 0.58, 0.46 + lift * 0.4)) * vec2(1.4, 3.2) + u_seed.zw + 7.2, octaves) - 0.56;
  float cirrusCover = smoothstep(0.0, 0.20, cirrusField) * exp(-pow((c.y - 0.44) * 2.6, 2.0)) * 0.52 * detail;

  // Volumetric cumulus shading from upper-left: bright sunlit linen crests over cool luminous undersides.
  float mainTowardLight = cumulusCluster(c + vec2(-0.07, 0.10), lift, flow, morph, 0.0, octaves);
  float crestLit = clamp(0.46 + (mainField - mainTowardLight) * 2.25 + (imp - 0.5) * 0.36, 0.0, 1.0);

  vec3 cloudBelly = mix(mix(u_mist, u_skyMid, 0.42), u_skyWarm, 0.14);
  vec3 cloudMid = mix(u_skyWarm, WARM_CREAM, 0.64);
  vec3 cloudCrest = mix(LINEN, HONEY_GOLD, clamp(u_tone.z * 0.26, 0.0, 0.48));
  vec3 mainCloud = mix(cloudBelly, cloudMid, smoothstep(0.14, 0.55, crestLit));
  mainCloud = mix(mainCloud, cloudCrest, smoothstep(0.46, 0.88, crestLit));
  mainCloud = mix(mainCloud, mainCloud * vec3(0.86, 0.90, 0.93), u_fx.w * 0.60);
  mainCloud = mix(mainCloud, mix(sky, cloudCrest, 0.58), smoothstep(0.56, 0.86, broad) * 0.24);

  vec3 foldCol = mix(mix(u_mist, u_skyMid, 0.48), cloudMid, smoothstep(0.38, 0.82, broad) * 0.42);
  vec3 cirrusCol = mix(mix(sky, LINEN, 0.64), u_skyWarm, 0.26);

  vec3 col = mix(sky, cirrusCol, cirrusCover);
  col = mix(col, foldCol, foldCover * (1.0 - mainCover * 0.48));
  col = mix(col, mainCloud, mainCover);

  // Breeze mood: layered diagonal painterly brushstrokes + luminous warm-sun sweep across the deck.
  if (u_fx.x > 0.0) {
    float waveA = exp(-pow((c.y - 0.20 - 0.11 * sin(c.x * 1.9 - t * 1.32 + u_seed.x)) * 2.6, 2.0));
    float waveB = exp(-pow((c.y + 0.14 - 0.09 * cos(c.x * 1.65 - t * 1.04 + u_seed.y)) * 3.0, 2.0));
    float waveC = exp(-pow((c.y - 0.02 - 0.07 * sin(c.x * 2.4 - t * 1.58 + u_seed.x * 1.7)) * 3.6, 2.0));
    float windGrain = brushField(c + vec2(-t * 0.68, 0.0) + u_seed.zw * 0.6, 0.72, 6.2, octaves);
    float fineStroke = brushField(sc + vec2(-t * 0.84, 0.12) + u_seed.wz * 0.5, 1.15, 7.4, max(2.0, octaves - 1.0));
    float breath = 0.74 + 0.26 * sin(t * 2.4 + u_seed.y);
    float ribbon = (smoothstep(0.38, 0.74, windGrain) * (waveA + waveB * 0.72)
      + smoothstep(0.46, 0.82, fineStroke) * waveC * 0.58) * breath * u_fx.x;
    col = mix(col, WARM_CREAM, clamp(ribbon * 0.64, 0.0, 0.68));

    // Luminous warm-sun band sweeping organically along the diagonal across the cloud crests.
    float sweepPos = fract(t * 0.24 + u_seed.x * 0.15) * 2.8 - 1.4;
    float sunBand = exp(-pow((c.x - sweepPos) * 1.65, 2.0)) * (0.48 + 0.52 * smoothstep(-0.35, 0.45, c.y));
    float sunBrush = smoothstep(0.32, 0.78, broad) * sunBand * (0.62 + 0.38 * mainCover) * u_fx.x;
    col = mix(col, mix(WARM_CREAM, HONEY_GOLD, 0.45), clamp(sunBrush * 0.48, 0.0, 0.46));
  }

  // Thinking mood: inward-gathering luminous pearl mist vortex + warm-celadon inner luminescence pulse.
  if (u_think > 0.0) {
    vec2 vp = p - vec2(-0.04, 0.05);
    float vRad = length(vp);
    float vAng = atan(vp.y, vp.x);
    float spiral = vAng + (1.0 - clamp(vRad, 0.0, 1.0)) * 2.25 - t * 0.72 + u_seed.x;
    vec2 swirlUv = vec2(cos(spiral), sin(spiral)) * (vRad * 2.15) + vec2(0.0, t * 0.38) + u_seed.zw * 0.5;
    float mistArm = fbm(swirlUv * vec2(1.45, 2.15), max(2.0, octaves));
    float inwardBand = sin(spiral * 3.0 + vRad * 5.2 + t * 1.15) * 0.5 + 0.5;
    float vortexEnv = smoothstep(0.96, 0.20, vRad) * smoothstep(0.03, 0.26, vRad);
    float pearlWhorl = smoothstep(0.36, 0.78, mistArm) * (0.42 + 0.58 * inwardBand) * vortexEnv;

    float pulse = 0.62 + 0.38 * sin(t * 1.68 + u_seed.y);
    float coreGlow = exp(-vRad * vRad * 3.35) * pulse;
    vec3 heartLight = mix(PEARL_CELADON, LINEN, 0.56);
    vec3 mistTint = mix(LINEN, PEARL_CELADON, 0.44);

    col = mix(col, mistTint, clamp(pearlWhorl * 0.56 * u_think, 0.0, 0.58));
    col = mix(col, mix(heartLight, WARM_CREAM, 0.24), clamp(coreGlow * 0.52 * u_think, 0.0, 0.54));
  }

  // Sunbreak mood: luminous painterly golden rays fanning from upper-left-center across the domes.
  if (u_fx.y > 0.0) {
    vec2 rayOrigin = vec2(-0.18, 1.04);
    vec2 dRay = p - rayOrigin;
    float ang = atan(dRay.x, -dRay.y);
    float rayNoise = fbm(vec2(ang * 4.6 + u_seed.x * 0.35, length(dRay) * 0.72 - t * 0.24), max(2.0, octaves - 1.0));
    float rays = smoothstep(0.30, 0.74, rayNoise) * (0.74 + 0.26 * broad);
    float fan = 1.0 - smoothstep(0.16, 0.96, abs(ang - 0.06));
    float pulse = 0.84 + 0.16 * sin(t * 1.3 + u_seed.y);
    float shaft = rays * fan * exp(-length(dRay) * 0.40) * pulse * u_fx.y;
    col = mix(col, HONEY_GOLD, clamp(shaft * 0.68, 0.0, 0.68));
    col = mix(col, HONEY_GOLD, mainCover * crestLit * 0.34 * u_fx.y);
  }

  // Rain mood: clearly legible delicate diagonal silvery-linen dry-brush rain threads.
  if (u_fx.z > 0.0) {
    float rain = rainThreads(p, t, 10.5, 0.64, 2.9 + u_seed.x)
      + 0.70 * rainThreads(p * 1.24 + 0.32, t, 15.0, 0.50, 7.3 + u_seed.y);
    float rainMask = smoothstep(0.98, 0.22, r);
    col = mix(col, RAIN_THREAD, clamp(rain * rainMask, 0.0, 1.0) * 0.56 * u_fx.z);
  }

  // Mist & still veils: serene silky low-chroma haze (pixel-still when flow == 0).
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum), u_tone.x);
  float veilWave = 0.82 + 0.36 * brushField(c * 1.15 + u_seed.zw * 1.2, 1.0, 2.4, octaves);
  col = mix(col, u_fog, clamp(u_tone.y * veilWave, 0.0, 0.82));

  // Matte ceramic-oil sphere form: soft upper-left studio daylight rolling into a cool-luminous
  // atmospheric shadow (zero muddy brown, zero specular hotspot or bright rim).
  vec3 L = normalize(vec3(-0.38, 0.54, 0.75));
  float wrapLit = clamp((dot(n, L) + 0.54) / 1.54, 0.0, 1.0);
  vec3 coolShadow = mix(vec3(0.85, 0.86, 0.91), u_mist * 0.88 + vec3(0.08), 0.45);
  vec3 softShadow = mix(coolShadow, vec3(0.91, 0.91, 0.94), 1.0 - detail);
  col *= mix(softShadow, vec3(1.03, 1.015, 0.995), smoothstep(0.04, 0.96, wrapLit));
  col *= 1.0 - pow(1.0 - z, 2.7) * mix(0.07, 0.13, detail);

  // Tactile impasto ridge shading softened automatically in misty/still moods so haze stays silky.
  float impastoScale = 1.0 - u_tone.y * 0.65;
  float ridge = clamp((imp - impLight) * 1.75, -0.32, 0.32) * detail * impastoScale;
  float bristle = (noise(vec2(sc.x * 4.5, sc.y * 32.0) + u_seed.zw) - 0.5) * impastoScale;
  float tooth = hash(floor(gl_FragCoord.xy)) - 0.5;
  col *= 1.0 + ridge * 0.21 + bristle * 0.036 * detail + tooth * 0.018;

  col = clamp(col, 0.0, 1.0);
  gl_FragColor = vec4(col * alpha, alpha);
}
`
