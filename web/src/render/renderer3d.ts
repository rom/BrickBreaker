// three.js renderer: the playfield as a lit, shadowed board standing in front
// of the animated 2D scene backdrop. Physics stays 2D – this only draws the
// same GameState in 3D (1 world unit = 100 field px, x right, z towards the
// player, y up; the field lies on y = 0).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAPSULE_COLOR, CAPSULE_LETTER } from '../game/capsules';
import type { Boss, BrickKind, GameState, Paddle, Particle, Pose, PowerUpKind, Projectile, RenderOptions, Renderer, SceneId, Theme } from '../game/types';
import { BRICK_H, BRICK_W, FIELD_H, FIELD_W, POWERUPS } from '../game/types';
import { getLang } from '../i18n';
import { drawBackground, sceneInfo, type SceneInfo } from './backgrounds';
import { characterHeight, drawCharacter } from './characters';
import { FRAME, computeLayout } from './layout';
import { bossPose } from './renderer2d';

type Quality = RenderOptions['quality'];

/** What each quality level costs. */
const QUALITY: Record<Quality, { dpr: number; shadow: number; bg: number; bgFps: number; sprite: number; boss: number; spriteFps: number; particles: number; ballSeg: number }> = {
  low: { dpr: 1, shadow: 0, bg: 1024, bgFps: 8, sprite: 160, boss: 256, spriteFps: 15, particles: 300, ballSeg: 16 },
  medium: { dpr: 1.5, shadow: 1024, bg: 1536, bgFps: 15, sprite: 224, boss: 384, spriteFps: 24, particles: 600, ballSeg: 24 },
  high: { dpr: 2, shadow: 2048, bg: 2048, bgFps: 24, sprite: 288, boss: 512, spriteFps: 30, particles: 1000, ballSeg: 32 },
  ultra: { dpr: 4, shadow: 2048, bg: 2048, bgFps: 30, sprite: 320, boss: 512, spriteFps: 60, particles: 1500, ballSeg: 40 },
};

const S = 0.01; // world units per field px
const HW = (FIELD_W * S) / 2; // 5
const HD = (FIELD_H * S) / 2; // 6
const FR = FRAME * S; // frame thickness
const BRICK_Y = 0.17; // brick height
const WALL_H = 0.42;
const TAU = Math.PI * 2;

const wx = (x: number) => x * S - HW;
const wz = (y: number) => y * S - HD;

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

const colorCache = new Map<string, THREE.Color>();
function col(c: string): THREE.Color {
  let v = colorCache.get(c);
  if (!v) {
    v = new THREE.Color(c);
    colorCache.set(c, v);
  }
  return v;
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function canvasTex(c: HTMLCanvasElement, srgb = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** soft round glow used by points, sprites and halos */
function glowTexture(): THREE.CanvasTexture {
  const c = canvas(128, 128);
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.2, 'rgba(255,255,255,0.75)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0.18)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return canvasTex(c, false);
}

/** dark crack lines on transparent, laid on top of damaged bricks */
function crackTexture(): THREE.CanvasTexture {
  const c = canvas(256, 128);
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(20,10,10,0.85)';
  g.lineCap = 'round';
  let s = 99;
  const R = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 5; k++) {
    let x = 128 + (R() - 0.5) * 40;
    let y = 64 + (R() - 0.5) * 30;
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(x, y);
    const a = R() * TAU;
    for (let i = 0; i < 6; i++) {
      x += Math.cos(a + (R() - 0.5) * 1.4) * 22;
      y += Math.sin(a + (R() - 0.5) * 1.4) * 12;
      g.lineTo(x, y);
      g.lineWidth = Math.max(1, 4 - i * 0.6);
    }
    g.stroke();
  }
  return canvasTex(c);
}

// Points with per-vertex colour and world-space size (additive glow).
const POINT_VS = /* glsl */ `
attribute float size;
attribute vec3 pcolor;
varying vec3 vColor;
uniform float uScale;
void main() {
  vColor = pcolor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * uScale / max(0.001, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const POINT_FS = /* glsl */ `
uniform sampler2D map;
varying vec3 vColor;
void main() {
  vec4 t = texture2D(map, gl_PointCoord);
  gl_FragColor = vec4(vColor * t.a, t.a);
}`;

class PointBatch {
  readonly geo = new THREE.BufferGeometry();
  readonly pos: Float32Array;
  readonly color: Float32Array;
  readonly size: Float32Array;
  readonly points: THREE.Points;
  n = 0;
  constructor(
    readonly cap: number,
    mat: THREE.ShaderMaterial,
  ) {
    this.pos = new Float32Array(cap * 3);
    this.color = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('pcolor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }
  begin(): void {
    this.n = 0;
  }
  push(x: number, y: number, z: number, c: THREE.Color, a: number, size: number): void {
    if (this.n >= this.cap || a <= 0.004) return;
    const i = this.n++;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.color[i * 3] = c.r * a;
    this.color[i * 3 + 1] = c.g * a;
    this.color[i * 3 + 2] = c.b * a;
    this.size[i] = size;
  }
  end(): void {
    this.geo.setDrawRange(0, this.n);
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.pcolor as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.size as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** A sprite whose texture is a small canvas we paint characters into. */
class CanvasSprite {
  readonly c: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly tex: THREE.CanvasTexture;
  readonly sprite: THREE.Sprite;
  lastPaint = -1;
  key = '';
  constructor(size: number, w = 1) {
    this.c = canvas(size * w, size);
    this.ctx = this.c.getContext('2d')!;
    this.tex = canvasTex(this.c);
    const m = new THREE.SpriteMaterial({ map: this.tex, transparent: true, depthWrite: false, toneMapped: false });
    this.sprite = new THREE.Sprite(m);
    this.sprite.center.set(0.5, 0);
  }
  dispose(): void {
    this.tex.dispose();
    this.sprite.material.dispose();
  }
}

interface PaddleRig {
  style: SceneInfo['paddleStyle'];
  group: THREE.Group;
  /** scaled along x with the paddle width */
  body: THREE.Object3D;
  left: THREE.Object3D;
  right: THREE.Object3D;
  aura: THREE.Mesh;
  cannons: THREE.Object3D;
}

interface BallRig {
  mesh: THREE.Mesh;
  ghost: THREE.Mesh;
  halo: THREE.Sprite;
}

const PROJ_KINDS: Projectile['kind'][] = ['pin', 'yarn', 'book', 'banana', 'coconut', 'note'];

export class Renderer3D implements Renderer {
  readonly mode = '3d' as const;
  readonly canvas: HTMLCanvasElement;
  private gl: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 1, 0.1, 600);
  private width = 1;
  private height = 1;
  private dprIn = 1;
  private quality: Quality = 'high';
  private qualityApplied = false;
  private sceneId: SceneId | null = null;
  private themeId = '';
  private disposables: { dispose(): void }[] = [];
  private raycaster = new THREE.Raycaster();
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpE = new THREE.Euler();
  private tmpS = new THREE.Vector3();
  private tmpC = new THREE.Color();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.12);

  // camera framing
  private camDist = 20;
  private camPitch = 0.95;
  private camTargetZ = 0;
  private camFollowX = 0;
  private lastTime = 0;

  // backdrop
  private bgCanvas = canvas(16, 9);
  private bgCtx = this.bgCanvas.getContext('2d')!;
  private bgTex: THREE.CanvasTexture;
  private bgMesh: THREE.Mesh;
  private bgLast = -1;
  private bgLang = '';

  // lights
  private hemi: THREE.HemisphereLight;
  private key: THREE.DirectionalLight;
  private rimL: THREE.PointLight;
  private rimR: THREE.PointLight;

  // board
  private board = new THREE.Group();
  private floorCanvas = canvas(512, 614);
  private floorTex: THREE.CanvasTexture;
  private wallMat: THREE.MeshStandardMaterial;
  private neonMat: THREE.MeshBasicMaterial;
  private neonMat2: THREE.MeshBasicMaterial;
  private floorMat: THREE.MeshStandardMaterial;

  // bricks
  private brickGeo: THREE.BufferGeometry;
  private brickMeshes = new Map<string, THREE.InstancedMesh>();
  private brickMats: Record<string, THREE.Material>;
  private brickCap = 0;
  private coreMesh!: THREE.InstancedMesh;
  private ribbonMesh!: THREE.InstancedMesh;
  private crackMesh!: THREE.InstancedMesh;
  private brickGroup = new THREE.Group();

  // balls
  private ballGeo: THREE.SphereGeometry;
  private ballMat: THREE.MeshStandardMaterial;
  private fireMat: THREE.MeshStandardMaterial;
  private ghostMat: THREE.MeshBasicMaterial;
  private balls: BallRig[] = [];
  private glowTex: THREE.CanvasTexture;
  private haloMat: THREE.SpriteMaterial;
  private fireHaloMat: THREE.SpriteMaterial;

  // paddles + hero
  private paddles: PaddleRig[] = [];
  private paddleStyle: SceneInfo['paddleStyle'] | null = null;
  private hero: CanvasSprite;
  private heroShadow: THREE.Mesh;

  // capsules, lasers, enemies, boss
  private capGeo: THREE.CapsuleGeometry;
  private capMats = new Map<PowerUpKind, THREE.MeshStandardMaterial>();
  private capsules: THREE.Mesh[] = [];
  private laserGeo = new THREE.BoxGeometry(0.035, 0.035, 0.32);
  private laserMat = new THREE.MeshBasicMaterial({ color: 0xff3a3a, toneMapped: false });
  private lasers: THREE.Mesh[] = [];
  private enemies: CanvasSprite[] = [];
  private boss: CanvasSprite;
  private bossShadow: THREE.Mesh;
  private projGeos: Record<Projectile['kind'], THREE.BufferGeometry>;
  private projMats: Record<Projectile['kind'], THREE.Material>;
  private projectiles: Record<Projectile['kind'], THREE.Mesh[]> = { pin: [], yarn: [], book: [], banana: [], coconut: [], note: [] };

  // effects
  private pointMat: THREE.ShaderMaterial;
  private sparks: PointBatch;
  private trails: PointBatch;
  private shardMesh: THREE.InstancedMesh;
  private flakeMesh: THREE.InstancedMesh;
  private texts: CanvasSprite[] = [];
  private shield: THREE.Mesh;
  private shieldGlow: THREE.Sprite;
  private warp = new THREE.Group();
  private warpDisc: THREE.Mesh;

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'game-canvas';
    container.appendChild(this.canvas);
    const gl = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.gl = gl;
    gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = 0.95;
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;

    // reflections for chrome balls, metal & gold bricks
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = env;
    this.scene.environmentIntensity = 0.28;
    this.track(env);

    this.glowTex = glowTexture();
    this.track(this.glowTex);

    // backdrop billboard (the 2D scene art)
    this.bgTex = canvasTex(this.bgCanvas);
    this.bgTex.anisotropy = 1;
    const bgMat = new THREE.MeshBasicMaterial({ map: this.bgTex, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
    this.bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), bgMat);
    this.bgMesh.renderOrder = -100;
    this.bgMesh.frustumCulled = false;
    this.scene.add(this.bgMesh);
    this.track(this.bgTex, bgMat, this.bgMesh.geometry);

    // lights
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x202028, 0.35);
    this.key = new THREE.DirectionalLight(0xffffff, 1.2);
    this.key.position.set(-4, 14, 7);
    this.key.target.position.set(0, 0, 0);
    this.key.shadow.bias = -0.0005;
    this.key.shadow.normalBias = 0.02;
    const sc = this.key.shadow.camera;
    sc.left = -7.5;
    sc.right = 7.5;
    sc.top = 8;
    sc.bottom = -8;
    sc.near = 2;
    sc.far = 40;
    this.rimL = new THREE.PointLight(0xffffff, 30, 22, 1.6);
    this.rimL.position.set(-6.5, 2.6, -5);
    this.rimR = new THREE.PointLight(0xffffff, 30, 22, 1.6);
    this.rimR.position.set(6.5, 2.6, -5);
    this.scene.add(this.hemi, this.key, this.key.target, this.rimL, this.rimR);

    // board
    this.floorTex = canvasTex(this.floorCanvas);
    this.floorMat = new THREE.MeshStandardMaterial({ map: this.floorTex, roughness: 0.55, metalness: 0.05 });
    this.wallMat = new THREE.MeshStandardMaterial({ color: 0x333344, roughness: 0.35, metalness: 0.4 });
    this.neonMat = new THREE.MeshBasicMaterial({ color: 0xff3df0, toneMapped: false });
    this.neonMat2 = new THREE.MeshBasicMaterial({ color: 0x29e6ff, toneMapped: false });
    this.track(this.floorTex, this.floorMat, this.wallMat, this.neonMat, this.neonMat2);
    this.buildBoard();
    this.scene.add(this.board);

    // bricks
    this.brickGeo = new RoundedBoxGeometry(BRICK_W * 0.92 * S, BRICK_Y, BRICK_H * 0.82 * S, 3, 0.045);
    this.track(this.brickGeo);
    const plastic = new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.0, envMapIntensity: 0.6 });
    const metal = new THREE.MeshStandardMaterial({ roughness: 0.22, metalness: 1, color: 0xe8ecf4 });
    const gold = new THREE.MeshStandardMaterial({ roughness: 0.16, metalness: 1, color: 0xffd36a, emissive: 0x4a3000, emissiveIntensity: 0.4 });
    const ice = new THREE.MeshPhysicalMaterial({ roughness: 0.04, metalness: 0, transparent: true, opacity: 0.62, clearcoat: 1, clearcoatRoughness: 0.05, emissive: 0x1a4a70, emissiveIntensity: 0.6, specularIntensity: 1 });
    const jelly = new THREE.MeshPhysicalMaterial({ roughness: 0.12, metalness: 0, transparent: true, opacity: 0.86, clearcoat: 1, clearcoatRoughness: 0.1, sheen: 1, sheenColor: new THREE.Color(0xffffff) });
    const glass = new THREE.MeshPhysicalMaterial({ roughness: 0.02, metalness: 0, transparent: true, opacity: 0.3, clearcoat: 1, color: 0xdff4ff, depthWrite: false });
    this.brickMats = { plastic, metal, gold, ice, jelly, glass };
    this.track(plastic, metal, gold, ice, jelly, glass);
    this.scene.add(this.brickGroup);
    this.ensureBrickCapacity(256);

    // balls
    this.ballGeo = new THREE.SphereGeometry(11 * S, 32, 20);
    this.ballMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.9, roughness: 0.12 });
    this.fireMat = new THREE.MeshStandardMaterial({ color: 0xffb040, emissive: 0xff5a00, emissiveIntensity: 3, roughness: 0.4, toneMapped: false });
    this.ghostMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthTest: false, depthWrite: false });
    this.haloMat = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xbfe8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.55 });
    this.fireHaloMat = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xff7a1a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.9 });
    this.track(this.ballGeo, this.ballMat, this.fireMat, this.ghostMat, this.haloMat, this.fireHaloMat);

    // hero + boss + shadows
    this.hero = new CanvasSprite(QUALITY.high.sprite, 0.8);
    this.hero.sprite.renderOrder = 3;
    this.scene.add(this.hero.sprite);
    this.boss = new CanvasSprite(QUALITY.high.boss, 1.2);
    this.boss.sprite.renderOrder = 2;
    this.scene.add(this.boss.sprite);
    const shadowTex = this.shadowTexture();
    const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, color: 0x000000, opacity: 0.55 });
    const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.heroShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.bossShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.scene.add(this.heroShadow, this.bossShadow);
    this.track(shadowTex, shadowMat, shadowGeo);

    // capsules
    this.capGeo = new THREE.CapsuleGeometry(0.16, 0.38, 6, 20);
    this.capGeo.rotateZ(Math.PI / 2);
    this.track(this.capGeo, this.laserGeo, this.laserMat);
    for (const k of POWERUPS) this.capMats.set(k, this.capsuleMaterial(k));

    // projectiles
    this.projGeos = this.projectileGeometries();
    this.projMats = {
      pin: new THREE.MeshStandardMaterial({ color: 0xf8f4ee, roughness: 0.25 }),
      yarn: new THREE.MeshStandardMaterial({ color: 0xff6aa8, roughness: 0.9 }),
      book: new THREE.MeshStandardMaterial({ color: 0x8a2a2a, roughness: 0.6 }),
      banana: new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.5, emissive: 0x2a2000 }),
      coconut: new THREE.MeshStandardMaterial({ color: 0x6a4424, roughness: 0.95 }),
      note: new THREE.MeshBasicMaterial({ color: 0x9af0ff, toneMapped: false }),
    };
    for (const k of PROJ_KINDS) this.track(this.projGeos[k], this.projMats[k]);

    // particles
    this.pointMat = new THREE.ShaderMaterial({
      uniforms: { map: { value: this.glowTex }, uScale: { value: 600 } },
      vertexShader: POINT_VS,
      fragmentShader: POINT_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.track(this.pointMat);
    this.sparks = new PointBatch(2000, this.pointMat);
    this.trails = new PointBatch(1200, this.pointMat);
    this.track(this.sparks.geo, this.trails.geo);
    this.scene.add(this.sparks.points, this.trails.points);
    const shardGeo = new THREE.BoxGeometry(1, 1, 1);
    const shardMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.1 });
    this.shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, 600);
    this.shardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardMesh.setColorAt(0, new THREE.Color());
    this.shardMesh.frustumCulled = false;
    this.shardMesh.castShadow = true;
    const flakeGeo = new THREE.PlaneGeometry(1, 0.6);
    const flakeMat = new THREE.MeshStandardMaterial({ roughness: 0.6, side: THREE.DoubleSide });
    this.flakeMesh = new THREE.InstancedMesh(flakeGeo, flakeMat, 600);
    this.flakeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flakeMesh.setColorAt(0, new THREE.Color());
    this.flakeMesh.frustumCulled = false;
    this.scene.add(this.shardMesh, this.flakeMesh);
    this.track(shardGeo, shardMat, flakeGeo, flakeMat);

    // shield & warp
    const shieldMat = new THREE.MeshBasicMaterial({ color: 0x7df9ff, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.shield = new THREE.Mesh(new THREE.BoxGeometry(FIELD_W * S, 0.06, 0.06), shieldMat);
    this.shield.position.set(0, 0.12, wz(FIELD_H - 8));
    this.shieldGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0x7df9ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.5 }));
    this.shieldGlow.scale.set(FIELD_W * S * 1.1, 0.6, 1);
    this.shieldGlow.position.copy(this.shield.position);
    this.scene.add(this.shield, this.shieldGlow);
    this.track(this.shield.geometry, shieldMat, this.shieldGlow.material);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff66d1, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.06, 12, 48), ringMat);
    const discTex = this.swirlTexture();
    const discMat = new THREE.MeshBasicMaterial({ map: discTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    this.warpDisc = new THREE.Mesh(new THREE.CircleGeometry(0.48, 48), discMat);
    this.warp.add(ring, this.warpDisc);
    this.warp.rotation.y = Math.PI / 2;
    this.warp.position.set(HW + 0.02, 0.5, wz(FIELD_H - 70));
    this.scene.add(this.warp);
    this.track(ring.geometry, ringMat, discTex, discMat, this.warpDisc.geometry);
  }

  private track(...items: { dispose(): void }[]): void {
    this.disposables.push(...items);
  }

  // ------------------------------------------------------------------ build helpers

  private shadowTexture(): THREE.CanvasTexture {
    const c = canvas(64, 64);
    const g = c.getContext('2d')!;
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return canvasTex(c, false);
  }

  private swirlTexture(): THREE.CanvasTexture {
    const c = canvas(256, 256);
    const g = c.getContext('2d')!;
    g.translate(128, 128);
    for (let i = 0; i < 6; i++) {
      g.rotate(TAU / 6);
      g.strokeStyle = i % 2 ? 'rgba(255,120,220,0.9)' : 'rgba(140,120,255,0.9)';
      g.lineWidth = 10;
      g.beginPath();
      for (let k = 0; k < 40; k++) {
        const a = k * 0.12;
        const r = k * 3;
        g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      g.stroke();
    }
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, 128);
    gr.addColorStop(0, 'rgba(255,255,255,0.9)');
    gr.addColorStop(1, 'rgba(255,80,200,0)');
    g.fillStyle = gr;
    g.fillRect(-128, -128, 256, 256);
    return canvasTex(c);
  }

  private capsuleMaterial(k: PowerUpKind): THREE.MeshStandardMaterial {
    // CapsuleGeometry UVs: u (canvas x) runs around the pill, v (canvas y) along it.
    const c = canvas(256, 192);
    const g = c.getContext('2d')!;
    const base = CAPSULE_COLOR[k];
    g.fillStyle = base;
    g.fillRect(0, 0, 256, 192);
    // white middle band with the letter on the front and the back
    g.fillStyle = '#fff8ee';
    g.fillRect(0, 58, 256, 76);
    g.fillStyle = 'rgba(0,0,0,0.18)';
    g.fillRect(0, 54, 256, 4);
    g.fillRect(0, 134, 256, 4);
    g.font = '900 56px system-ui, "Segoe UI", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const x of [32, 96, 160, 224]) {
      g.save();
      g.translate(x, 96);
      g.rotate(-Math.PI / 2);
      g.scale(-1, 1);
      g.fillStyle = base;
      g.fillText(CAPSULE_LETTER[k], 0, 3);
      g.restore();
    }
    const tex = canvasTex(c);
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.22, metalness: 0.05, emissive: col(base), emissiveIntensity: 0.22 });
    this.track(tex, m);
    return m;
  }

  private projectileGeometries(): Record<Projectile['kind'], THREE.BufferGeometry> {
    const pin = new THREE.LatheGeometry(
      [
        [0, 0],
        [0.06, 0.01],
        [0.08, 0.08],
        [0.05, 0.16],
        [0.035, 0.2],
        [0.05, 0.25],
        [0.03, 0.29],
        [0, 0.3],
      ].map(([x, y]) => new THREE.Vector2(x, y)),
      16,
    );
    pin.translate(0, -0.15, 0);
    const banana = new THREE.TorusGeometry(0.14, 0.04, 8, 16, Math.PI * 0.8);
    const book = new THREE.BoxGeometry(0.24, 0.06, 0.18);
    const yarn = new THREE.SphereGeometry(0.11, 16, 12);
    const coconut = new THREE.SphereGeometry(0.12, 16, 12);
    const head = new THREE.SphereGeometry(0.06, 10, 8);
    head.scale(1.3, 1, 1);
    const stem = new THREE.BoxGeometry(0.02, 0.2, 0.02);
    stem.translate(0.07, 0.1, 0);
    const note = mergeGeometries([head, stem])!;
    head.dispose();
    stem.dispose();
    return { pin, banana, book, yarn, coconut, note };
  }

  private buildBoard(): void {
    const B = this.board;
    // slab under the playfield
    const slabMat = new THREE.MeshStandardMaterial({ color: 0x15121c, roughness: 0.6, metalness: 0.2 });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(FIELD_W * S + FR * 2 + 0.1, 0.5, FIELD_H * S + FR * 2 + 0.5), slabMat);
    slab.position.set(0, -0.25 - 0.002, 0.2);
    slab.receiveShadow = true;
    B.add(slab);
    // floor of the field
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(FIELD_W * S, FIELD_H * S + 0.6), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, 0.3);
    floor.receiveShadow = true;
    B.add(floor);
    // walls (left, right, top) with neon strips
    const mk = (w: number, d: number, x: number, z: number) => {
      const m = new THREE.Mesh(new RoundedBoxGeometry(w, WALL_H, d, 2, 0.06), this.wallMat);
      m.position.set(x, WALL_H / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      B.add(m);
      const n = new THREE.Mesh(new THREE.BoxGeometry(w * (w > d ? 0.98 : 0.3), 0.03, d * (d > w ? 0.98 : 0.3)), this.neonMat);
      n.position.set(x, WALL_H + 0.012, z);
      B.add(n);
      const n2 = new THREE.Mesh(new THREE.BoxGeometry(w > d ? w * 0.98 : 0.025, 0.025, d > w ? d * 0.98 : 0.025), this.neonMat2);
      n2.position.set(x + (w > d ? 0 : (x < 0 ? 1 : -1) * (w / 2 + 0.001)), WALL_H * 0.5, z + (w > d ? w * 0 + d / 2 + 0.001 : 0));
      B.add(n2);
      this.track(m.geometry, n.geometry, n2.geometry);
    };
    const depth = FIELD_H * S + FR + 0.4;
    mk(FR, depth, -HW - FR / 2, -FR / 2 + 0.2);
    mk(FR, depth, HW + FR / 2, -FR / 2 + 0.2);
    mk(FIELD_W * S + FR * 2, FR, 0, -HD - FR / 2);
    this.track(slab.geometry, slabMat, floor.geometry);
  }

  private paintFloor(info: SceneInfo, theme: Theme): void {
    const c = this.floorCanvas;
    const g = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    const base = new THREE.Color(info.floor).lerp(new THREE.Color(theme.hudBg || '#101018'), 0.35);
    const top = '#' + base.clone().multiplyScalar(0.7).getHexString();
    const bot = '#' + base.clone().multiplyScalar(1.15).getHexString();
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, top);
    gr.addColorStop(1, bot);
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    // subtle grid in the theme accent
    g.strokeStyle = theme.accent;
    g.globalAlpha = 0.08;
    g.lineWidth = 1.5;
    const step = w / 14;
    for (let x = step; x < w; x += step) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, h);
      g.stroke();
    }
    for (let y = step; y < h; y += step) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
    g.globalAlpha = 1;
    const vg = g.createRadialGradient(w / 2, h * 0.55, w * 0.15, w / 2, h * 0.55, w * 0.85);
    vg.addColorStop(0, 'rgba(255,255,255,0.06)');
    vg.addColorStop(1, 'rgba(0,0,0,0.35)');
    g.fillStyle = vg;
    g.fillRect(0, 0, w, h);
    // the bottom "danger" edge
    const dg = g.createLinearGradient(0, h * 0.94, 0, h);
    dg.addColorStop(0, 'rgba(255,60,90,0)');
    dg.addColorStop(1, 'rgba(255,60,90,0.25)');
    g.fillStyle = dg;
    g.fillRect(0, h * 0.94, w, h * 0.06);
    this.floorTex.needsUpdate = true;
  }

  private ensureBrickCapacity(n: number): void {
    if (n <= this.brickCap) return;
    const cap = Math.max(n, this.brickCap * 2, 256);
    for (const m of this.brickMeshes.values()) {
      this.brickGroup.remove(m);
      m.dispose();
    }
    this.brickMeshes.clear();
    if (this.coreMesh) {
      this.brickGroup.remove(this.coreMesh, this.ribbonMesh, this.crackMesh);
      this.coreMesh.dispose();
      this.ribbonMesh.dispose();
      this.crackMesh.dispose();
      this.coreMesh.geometry.dispose();
      (this.coreMesh.material as THREE.Material).dispose();
      this.ribbonMesh.geometry.dispose();
      (this.ribbonMesh.material as THREE.Material).dispose();
      this.crackMesh.geometry.dispose();
      const cm = this.crackMesh.material as THREE.MeshBasicMaterial;
      cm.map?.dispose();
      cm.dispose();
    }
    for (const [name, mat] of Object.entries(this.brickMats)) {
      const m = new THREE.InstancedMesh(this.brickGeo, mat, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, new THREE.Color());
      m.castShadow = name !== 'glass';
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      this.brickMeshes.set(name, m);
      this.brickGroup.add(m);
    }
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.coreMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.11, 14, 10), coreMat, cap);
    this.coreMesh.setColorAt(0, new THREE.Color());
    const rib1 = new THREE.BoxGeometry(BRICK_W * 0.94 * S, BRICK_Y + 0.012, 0.05);
    const rib2 = new THREE.BoxGeometry(0.05, BRICK_Y + 0.012, BRICK_H * 0.84 * S);
    const bow = new THREE.TorusGeometry(0.05, 0.018, 6, 12);
    bow.rotateX(Math.PI / 2);
    bow.translate(0, BRICK_Y / 2 + 0.02, 0);
    const ribbon = mergeGeometries([rib1, rib2, bow])!;
    rib1.dispose();
    rib2.dispose();
    bow.dispose();
    this.ribbonMesh = new THREE.InstancedMesh(ribbon, new THREE.MeshStandardMaterial({ color: 0xfff2c0, roughness: 0.35, metalness: 0.3 }), cap);
    const crack = new THREE.PlaneGeometry(BRICK_W * 0.86 * S, BRICK_H * 0.76 * S);
    crack.rotateX(-Math.PI / 2);
    this.crackMesh = new THREE.InstancedMesh(crack, new THREE.MeshBasicMaterial({ map: crackTexture(), transparent: true, depthWrite: false, color: 0xffffff }), cap);
    for (const m of [this.coreMesh, this.ribbonMesh, this.crackMesh]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      this.brickGroup.add(m);
    }
    this.ribbonMesh.castShadow = true;
    this.brickCap = cap;
  }

  private buildPaddle(style: SceneInfo['paddleStyle'], theme: Theme): PaddleRig {
    const group = new THREE.Group();
    const body = new THREE.Group();
    const left = new THREE.Group();
    const right = new THREE.Group();
    const cannons = new THREE.Group();
    group.add(body, left, right, cannons);
    const accent = col(theme.paddle || '#ff3df0');
    const std = (c: THREE.ColorRepresentation, r = 0.5, m = 0, extra: THREE.MeshStandardMaterialParameters = {}) => {
      const mat = new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m, ...extra });
      return mat;
    };
    const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };
    const wheels = (parent: THREE.Object3D, r: number, color: number) => {
      const g = new THREE.CylinderGeometry(r, r, 0.05, 16).rotateX(Math.PI / 2);
      const mt = std(color, 0.6);
      add(parent, g, mt, 0, -0.06, 0.1);
      add(parent, g, mt, 0, -0.06, -0.1);
    };
    switch (style) {
      case 'skateboard': {
        add(body, new RoundedBoxGeometry(1, 0.07, 0.3, 2, 0.03), std(accent, 0.35, 0.1));
        add(body, new THREE.BoxGeometry(0.8, 0.008, 0.12), std(0x1a1a24, 0.95), 0, 0.036, 0);
        for (const end of [left, right]) {
          add(end, new THREE.BoxGeometry(0.06, 0.03, 0.22), std(0xc8c8d0, 0.3, 1), 0, -0.04, 0);
          wheels(end, 0.045, 0xfff2a0);
        }
        break;
      }
      case 'tray': {
        add(body, new RoundedBoxGeometry(1, 0.04, 0.32, 2, 0.018), std(0xdfe3ea, 0.18, 1));
        add(body, new THREE.BoxGeometry(1, 0.05, 0.02), std(0xcfd3da, 0.2, 1), 0, 0.03, 0.15);
        add(body, new THREE.BoxGeometry(1, 0.05, 0.02), std(0xcfd3da, 0.2, 1), 0, 0.03, -0.15);
        for (const end of [left, right]) add(end, new THREE.TorusGeometry(0.06, 0.015, 8, 16, Math.PI).rotateY(Math.PI / 2), std(0xdfe3ea, 0.2, 1), 0, 0.02, 0);
        add(cannons, new THREE.CylinderGeometry(0.02, 0.02, 0.1, 8), std(0xffffff, 0.3), 0, 0.1, 0);
        break;
      }
      case 'cushion': {
        add(body, new RoundedBoxGeometry(1, 0.14, 0.34, 4, 0.065), std(accent.clone().lerp(new THREE.Color(0xff9ac0), 0.4), 0.95));
        for (const end of [left, right]) add(end, new THREE.SphereGeometry(0.04, 10, 8), std(0xffd23f, 0.7), 0, 0, 0.17);
        break;
      }
      case 'cart': {
        add(body, new RoundedBoxGeometry(1, 0.14, 0.3, 2, 0.04), std(0xffd23f, 0.35, 0.2));
        add(body, new THREE.BoxGeometry(1.01, 0.03, 0.31), std(accent, 0.4), 0, 0.02, 0);
        for (const end of [left, right]) wheels(end, 0.06, 0x222222);
        break;
      }
      case 'surfboard': {
        const g = new THREE.SphereGeometry(0.5, 24, 12);
        g.scale(1, 0.07, 0.32);
        add(body, g, std(0xfaf6ec, 0.25));
        add(body, new THREE.BoxGeometry(0.9, 0.04, 0.03), std(accent, 0.4), 0, 0.018, 0);
        add(cannons, new THREE.ConeGeometry(0.04, 0.1, 8).rotateX(Math.PI), std(accent, 0.4), 0, -0.05, 0);
        break;
      }
      case 'log': {
        const bark = new THREE.CylinderGeometry(0.12, 0.12, 1, 16).rotateZ(Math.PI / 2);
        add(body, bark, std(0x6a4424, 0.95));
        for (const [end, s] of [
          [left, -1],
          [right, 1],
        ] as [THREE.Group, number][]) {
          add(end, new THREE.CircleGeometry(0.115, 16).rotateY((s * Math.PI) / 2), std(0xd8b080, 0.8), 0, 0, 0);
        }
        break;
      }
      case 'vine': {
        add(body, new THREE.CylinderGeometry(0.045, 0.045, 1, 10).rotateZ(Math.PI / 2), std(0x3a7a2a, 0.7));
        const leafG = new THREE.SphereGeometry(0.07, 8, 6);
        leafG.scale(1.4, 0.2, 0.8);
        const leafM = std(0x4aaa3a, 0.6);
        for (let i = 0; i < 7; i++) add(body, leafG, leafM, -0.42 + i * 0.14, 0.03, i % 2 ? 0.07 : -0.07);
        for (const end of [left, right]) add(end, new THREE.SphereGeometry(0.05, 10, 8), std(0xff5ab0, 0.5), 0, 0.02, 0);
        break;
      }
    }
    // laser cannons on both ends
    const cg = new THREE.CylinderGeometry(0.025, 0.03, 0.14, 10).rotateX(Math.PI / 2);
    const cm = new THREE.MeshStandardMaterial({ color: 0xff4040, emissive: 0xff2020, emissiveIntensity: 1.5, toneMapped: false });
    add(left, cg, cm, 0.05, 0.08, -0.05);
    add(right, cg, cm, -0.05, 0.08, -0.05);
    const auraMat = new THREE.MeshBasicMaterial({ map: this.glowTex, color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const aura = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), auraMat);
    aura.position.y = -0.08;
    group.add(aura);
    this.scene.add(group);
    return { style, group, body, left, right, aura, cannons };
  }

  private disposePaddle(r: PaddleRig): void {
    this.scene.remove(r.group);
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    r.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        geos.add(m.geometry);
        const mm = m.material;
        if (Array.isArray(mm)) mm.forEach((x) => mats.add(x));
        else mats.add(mm);
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
  }

  // ------------------------------------------------------------------ public API

  resize(width: number, height: number, dpr: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.dprIn = dpr || 1;
    this.applySize();
  }

  private applySize(): void {
    const q = QUALITY[this.quality];
    const pr = Math.min(this.dprIn, q.dpr);
    this.gl.setPixelRatio(pr);
    this.gl.setSize(this.width, this.height, false);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.pointMat.uniforms.uScale.value = (this.height * pr) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    // backdrop canvas follows the screen aspect, capped by quality
    let bw = Math.min(q.bg, this.width * pr);
    let bh = (bw * this.height) / this.width;
    if (bh > q.bg) {
      bh = q.bg;
      bw = (bh * this.width) / this.height;
    }
    bw = Math.max(64, Math.round(bw));
    bh = Math.max(64, Math.round(bh));
    if (this.bgCanvas.width !== bw || this.bgCanvas.height !== bh) {
      this.bgCanvas.width = bw;
      this.bgCanvas.height = bh;
      this.bgTex.dispose();
      this.bgLast = -1;
    }
    this.fitCamera();
  }

  /** Find pitch, distance and target so the board fills the same screen box the 2D layout uses. */
  private fitCamera(): void {
    const L = computeLayout(this.width, this.height);
    const fr = FRAME * L.scale;
    const x0 = L.field.x - fr;
    const x1 = L.field.x + L.field.w + fr;
    const y0 = L.field.y - fr;
    const y1 = L.field.y + L.field.h + fr + 30 * L.scale;
    // NDC box (with a little slack – the perspective trapezoid may spill a bit at the near corners)
    const nx0 = (x0 / this.width) * 2 - 1;
    const nx1 = (x1 / this.width) * 2 - 1;
    const ny0 = 1 - (y1 / this.height) * 2;
    const ny1 = 1 - (y0 / this.height) * 2;
    const slackX = 0.04 + (L.landscape ? 0.03 : 0);
    const portrait = this.height > this.width;
    this.camPitch = portrait ? 1.12 : 0.98; // radians below horizontal
    const pts: THREE.Vector3[] = [];
    for (const x of [-HW - FR - 0.15, HW + FR + 0.15])
      for (const z of [-HD - FR, HD + 0.35]) {
        pts.push(new THREE.Vector3(x, 0, z));
        pts.push(new THREE.Vector3(x, WALL_H, z));
      }
    pts.push(new THREE.Vector3(0, 1.0, HD + 0.2)); // hero's head
    pts.push(new THREE.Vector3(0, 1.4, -HD + 0.4)); // a boss's head at the top
    const cam = this.camera;
    const v = this.tmpV;
    const fits = (d: number, tz: number): { ok: boolean; cy: number } => {
      this.placeCamera(d, tz, 0, 0, 0);
      cam.updateMatrixWorld();
      let ok = true;
      let ymin = 9;
      let ymax = -9;
      for (const p of pts) {
        v.copy(p).project(cam);
        if (v.x < nx0 - slackX || v.x > nx1 + slackX || v.y < ny0 - 0.03 || v.y > ny1 + 0.03 || v.z > 1) ok = false;
        ymin = Math.min(ymin, v.y);
        ymax = Math.max(ymax, v.y);
      }
      return { ok, cy: (ymin + ymax) / 2 - (ny0 + ny1) / 2 };
    };
    let best = { d: 30, tz: 0 };
    let bestD = Infinity;
    for (let tz = -3; tz <= 3.001; tz += 0.25) {
      let lo = 4;
      let hi = 120;
      if (!fits(hi, tz).ok) continue;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid, tz).ok) hi = mid;
        else lo = mid;
      }
      // prefer the vertically centred solution among similar distances
      const score = hi + Math.abs(fits(hi, tz).cy) * 2;
      if (score < bestD) {
        bestD = score;
        best = { d: hi, tz };
      }
    }
    this.camDist = best.d;
    this.camTargetZ = best.tz;
    this.placeCamera(this.camDist, this.camTargetZ, 0, 0, 0);
  }

  private placeCamera(d: number, tz: number, fx: number, sx: number, sy: number): void {
    const p = this.camPitch;
    const cam = this.camera;
    cam.position.set(fx + sx, Math.sin(p) * d + sy, tz + Math.cos(p) * d);
    cam.lookAt(fx * 0.6 + sx * 0.5, 0, tz);
  }

  clientToFieldX(clientX: number): number {
    const r = this.canvas.getBoundingClientRect();
    const p0 = this.paddles[0]?.group.position;
    // project the paddle line to find the screen row, then cast through (clientX, that row)
    this.tmpV.set(p0 ? p0.x : 0, 0.12, p0 ? p0.z : wz(FIELD_H - 80)).project(this.camera);
    const ndcX = ((clientX - r.left) / Math.max(1, r.width)) * 2 - 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, this.tmpV.y), this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.plane, this.tmpV2);
    if (!hit) return FIELD_W / 2;
    return (hit.x + HW) / S;
  }

  destroy(): void {
    for (const p of this.paddles) this.disposePaddle(p);
    this.paddles = [];
    for (const m of this.brickMeshes.values()) m.dispose();
    for (const m of [this.coreMesh, this.ribbonMesh, this.crackMesh]) {
      m.dispose();
      m.geometry.dispose();
      const mm = m.material as THREE.MeshBasicMaterial;
      mm.map?.dispose();
      mm.dispose();
    }
    this.shardMesh.dispose();
    this.flakeMesh.dispose();
    this.hero.dispose();
    this.boss.dispose();
    for (const e of this.enemies) e.dispose();
    for (const t of this.texts) t.dispose();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.gl.renderLists.dispose();
    this.gl.dispose();
    this.gl.forceContextLoss();
    this.canvas.remove();
  }

  // ------------------------------------------------------------------ frame

  render(s: GameState, time: number, o: RenderOptions): void {
    const dt = clamp(time - this.lastTime, 0, 0.1);
    this.lastTime = time;
    if (o.quality !== this.quality || !this.qualityApplied) {
      this.qualityApplied = true;
      this.quality = o.quality;
      const sh = QUALITY[o.quality].shadow;
      this.gl.shadowMap.enabled = sh > 0;
      this.key.castShadow = sh > 0;
      if (sh > 0) {
        this.key.shadow.mapSize.set(sh, sh);
        this.key.shadow.map?.dispose();
        this.key.shadow.map = null;
      }
      this.scene.traverse((ob) => {
        const m = (ob as THREE.Mesh).material as THREE.Material | undefined;
        if (m && 'needsUpdate' in m) m.needsUpdate = true;
      });
      this.applySize();
    }
    const info = sceneInfo(s.scene);
    if (s.scene !== this.sceneId || o.theme.id !== this.themeId) this.applyLook(s.scene, info, o.theme);
    const energy = clamp(s.combo / 25 + (s.boss ? 0.4 + s.boss.phase * 0.25 : 0) + (s.phase === 'levelClear' || s.phase === 'victory' ? 1 : 0), 0, 1);

    this.updateBackdrop(s, time, o, energy);
    this.sparks.begin();
    this.updateCamera(s, dt, o);
    this.updateBricks(s, time);
    this.updatePaddles(s, time, o, info);
    this.updateHero(s, time, o);
    this.updateBalls(s, time, o);
    this.updateCapsules(s, time);
    this.updateLasers(s);
    this.updateEnemies(s, time);
    this.updateBoss(s, time);
    this.updateParticles(s, time, o);
    // shield + warp
    this.shield.visible = this.shieldGlow.visible = s.shield > 0;
    if (s.shield > 0) {
      const a = 0.55 + 0.25 * Math.sin(time * 6);
      (this.shield.material as THREE.MeshBasicMaterial).opacity = a;
      this.shieldGlow.material.opacity = a * 0.6;
    }
    this.warp.visible = s.warpOpen;
    if (s.warpOpen) {
      this.warpDisc.rotation.z = time * 3;
      this.warp.scale.setScalar(1 + Math.sin(time * 5) * 0.05);
    }
    // accent lights pulse with the excitement
    const pulse = 1 + energy * (0.6 + 0.4 * Math.sin(time * 8));
    this.rimL.intensity = 10 * pulse;
    this.rimR.intensity = 10 * pulse;
    this.gl.render(this.scene, this.camera);
  }

  private applyLook(scene: SceneId, info: SceneInfo, theme: Theme): void {
    this.sceneId = scene;
    this.themeId = theme.id;
    const amb = col(info.ambient);
    const acc = col(info.accent);
    this.hemi.color.copy(new THREE.Color(0xffffff).lerp(amb, 0.35));
    this.hemi.groundColor.copy(amb.clone().multiplyScalar(0.4));
    this.key.color.copy(new THREE.Color(0xfff6e8).lerp(acc, 0.12));
    this.rimL.color.copy(col(theme.accent));
    this.rimR.color.copy(acc);
    this.wallMat.color.copy(col(theme.frame || '#2a2a3a')).lerp(acc, 0.25);
    this.neonMat.color.copy(col(theme.accent));
    this.neonMat2.color.copy(col(theme.accent2 || info.accent));
    this.ballMat.color.copy(col(theme.ball || '#ffffff'));
    this.paintFloor(info, theme);
    // rebuild paddles in the scene style / theme colours
    for (const p of this.paddles) this.disposePaddle(p);
    this.paddles = [];
    this.paddleStyle = info.paddleStyle;
    this.bgLast = -1;
  }

  private updateBackdrop(s: GameState, time: number, o: RenderOptions, energy: number): void {
    const q = QUALITY[o.quality];
    const reduce = o.reduceMotion;
    if (this.bgLast < 0 || this.bgLang !== getLang() || (!reduce && time - this.bgLast >= 1 / q.bgFps)) {
      this.bgLast = time;
      this.bgLang = getLang();
      drawBackground(this.bgCtx, s.scene, this.bgCanvas.width, this.bgCanvas.height, reduce ? 0 : time, { quality: o.quality, reduceMotion: reduce, energy });
      this.bgTex.needsUpdate = true;
    }
  }

  private updateCamera(s: GameState, dt: number, o: RenderOptions): void {
    const p0 = s.paddles[0];
    const target = p0 ? wx(p0.x) * 0.08 : 0;
    this.camFollowX += (target - this.camFollowX) * Math.min(1, dt * 3);
    let sx = 0;
    let sy = 0;
    if (s.shake > 0 && !o.reduceMotion) {
      const k = s.shake * s.shake * 0.18;
      sx = (Math.random() - 0.5) * k;
      sy = (Math.random() - 0.5) * k;
    }
    this.placeCamera(this.camDist, this.camTargetZ, this.camFollowX, sx, sy);
    this.camera.updateMatrixWorld();
    // backdrop billboard: far behind the board, always filling the view
    const D = this.camDist * 2.2;
    const dir = this.camera.getWorldDirection(this.tmpV);
    this.bgMesh.position.copy(this.camera.position).addScaledVector(dir, D);
    this.bgMesh.quaternion.copy(this.camera.quaternion);
    const hh = 2 * D * Math.tan((this.camera.fov * Math.PI) / 360) * 1.04;
    this.bgMesh.scale.set(hh * this.camera.aspect, hh, 1);
  }

  private updateBricks(s: GameState, time: number): void {
    this.ensureBrickCapacity(s.bricks.length);
    const counts: Record<string, number> = { plastic: 0, metal: 0, gold: 0, ice: 0, jelly: 0, glass: 0 };
    let cores = 0;
    let ribbons = 0;
    let cracks = 0;
    const m4 = this.tmpM;
    const q = this.tmpQ;
    const sc = this.tmpS;
    const pos = this.tmpV;
    const c = this.tmpC;
    const geoW = BRICK_W * 0.92 * S;
    const geoD = BRICK_H * 0.82 * S;
    for (const b of s.bricks) {
      if (!b.alive) continue;
      const kind = brickMat(b.kind);
      const mesh = this.brickMeshes.get(kind)!;
      const i = counts[kind]++;
      let sx = (b.w * 0.92 * S) / geoW;
      let sy = 1;
      let sz = (b.h * 0.82 * S) / geoD;
      let lift = 0;
      if (b.kind === 'jelly') {
        const wob = Math.sin(time * 9 + b.id * 1.7) * (0.04 + b.flash * 0.16);
        sx *= 1 + wob;
        sz *= 1 + wob;
        sy *= 1 - wob * 1.6;
      }
      if (b.flash > 0) {
        lift = b.flash * 0.05;
        sy *= 1 + b.flash * 0.15;
      }
      pos.set(wx(b.x + b.w / 2), (BRICK_Y * sy) / 2 + lift, wz(b.y + b.h / 2));
      q.identity();
      sc.set(sx, sy, sz);
      m4.compose(pos, q, sc);
      mesh.setMatrixAt(i, m4);
      // colour: damage darkens, hits flash towards white
      c.copy(col(b.kind === 'gold' ? '#ffd36a' : b.kind === 'captive' ? '#dff4ff' : b.color || '#ff5a7a'));
      if (b.kind === 'metal') c.lerp(col('#e8ecf4'), 0.55);
      if (b.maxHp > 1 && b.kind !== 'gold') c.multiplyScalar(1 - (1 - b.hp / b.maxHp) * 0.35);
      if (b.flash > 0) c.lerp(col('#ffffff'), b.flash * 0.7);
      mesh.setColorAt(i, c);
      if (b.kind === 'explosive') {
        const k = 0.8 + 0.35 * Math.sin(time * 8 + b.id);
        pos.y = BRICK_Y * sy + 0.02;
        sc.set(k, k * 0.6, k);
        m4.compose(pos, q, sc);
        this.coreMesh.setMatrixAt(cores, m4);
        this.coreMesh.setColorAt(cores, c.setRGB(1, 0.45 + 0.3 * Math.sin(time * 12 + b.id), 0.1));
        this.sparks.push(pos.x, pos.y + 0.03, pos.z, c, 0.35 + 0.25 * k, 0.55);
        cores++;
      } else if (b.kind === 'gift') {
        pos.y = (BRICK_Y * sy) / 2 + lift;
        sc.set(sx, sy, sz);
        m4.compose(pos, q, sc);
        this.ribbonMesh.setMatrixAt(ribbons++, m4);
      }
      if (b.hp < b.maxHp && b.kind !== 'gold' && b.kind !== 'ice') {
        const dmg = 1 - b.hp / b.maxHp;
        pos.y = BRICK_Y * sy + lift + 0.003;
        sc.set(sx * (0.5 + dmg * 0.6), 1, sz * (0.5 + dmg * 0.6));
        m4.compose(pos, q, sc);
        this.crackMesh.setMatrixAt(cracks++, m4);
      }
    }
    for (const [k, m] of this.brickMeshes) {
      m.count = counts[k];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    this.coreMesh.count = cores;
    this.coreMesh.instanceMatrix.needsUpdate = true;
    if (this.coreMesh.instanceColor) this.coreMesh.instanceColor.needsUpdate = true;
    this.ribbonMesh.count = ribbons;
    this.ribbonMesh.instanceMatrix.needsUpdate = true;
    this.crackMesh.count = cracks;
    this.crackMesh.instanceMatrix.needsUpdate = true;
  }

  private updatePaddles(s: GameState, time: number, o: RenderOptions, info: SceneInfo): void {
    if (this.paddleStyle !== info.paddleStyle) {
      for (const p of this.paddles) this.disposePaddle(p);
      this.paddles = [];
      this.paddleStyle = info.paddleStyle;
    }
    while (this.paddles.length < s.paddles.length) this.paddles.push(this.buildPaddle(info.paddleStyle, o.theme));
    for (let i = 0; i < this.paddles.length; i++) {
      const rig = this.paddles[i];
      const p: Paddle | undefined = s.paddles[i];
      rig.group.visible = !!p;
      if (!p) continue;
      const sq = p.squash;
      const w = p.w * (1 + sq * 0.08) * S;
      rig.group.position.set(wx(p.x), 0.12 - sq * 0.03, wz(p.y + p.h / 2));
      rig.body.scale.set(w, 1 - sq * 0.35, 1);
      rig.left.position.set(-w / 2 + 0.07, 0, 0);
      rig.right.position.set(w / 2 - 0.07, 0, 0);
      rig.group.rotation.z = p.stun > 0 && !o.reduceMotion ? Math.sin(time * 30) * 0.08 : -clamp(p.vx / 6000, -0.08, 0.08);
      rig.group.rotation.x = p.stun > 0 ? Math.sin(time * 23) * 0.06 : 0;
      // cannons only while lasers are active
      const laser = p.laser > 0;
      rig.left.children.forEach((ch, k) => (ch.visible = k < rig.left.children.length - 1 || laser));
      rig.right.children.forEach((ch, k) => (ch.visible = k < rig.right.children.length - 1 || laser));
      const auraCol = p.catch > 0 ? '#5dff8a' : p.laser > 0 ? '#ff5a5a' : p.magnet > 0 ? '#a68bff' : p.flash > 0 ? '#ffffff' : '';
      rig.aura.visible = !!auraCol;
      if (auraCol) {
        const am = rig.aura.material as THREE.MeshBasicMaterial;
        am.color.copy(col(auraCol));
        am.opacity = (p.flash > 0 && !p.catch && !p.laser && !p.magnet ? p.flash : 0.75 + 0.25 * Math.sin(time * 6)) * 0.9;
        rig.aura.scale.set(w * 1.5, 1, 0.9);
      }
      rig.group.traverse((ob) => {
        if ((ob as THREE.Mesh).isMesh) ob.castShadow = i === 0 || true;
      });
    }
  }

  private updateHero(s: GameState, time: number, o: RenderOptions): void {
    const p = s.paddles[0];
    const hs = this.hero;
    hs.sprite.visible = !!p;
    this.heroShadow.visible = !!p;
    if (!p) return;
    const q = QUALITY[o.quality];
    const riding: Pose[] = ['cheer', 'sad', 'hit', 'dizzy', 'victory', 'defeat', 'throw', 'taunt', 'dance', 'talk'];
    let pose: Pose = riding.includes(s.heroPose) ? s.heroPose : 'idle';
    if (pose === 'idle' && s.combo >= 10) pose = 'dance';
    const facing: 1 | -1 = p.vx < -30 ? -1 : 1;
    const size = q.sprite;
    if (hs.c.height !== size) {
      hs.c.height = size;
      hs.c.width = Math.round(size * 0.8);
      hs.tex.dispose();
    }
    if (time - hs.lastPaint >= 1 / q.spriteFps || hs.lastPaint < 0) {
      hs.lastPaint = time;
      const g = hs.ctx;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, hs.c.width, hs.c.height);
      const scale = (size * 0.9) / characterHeight(s.hero);
      drawCharacter(g, s.hero, hs.c.width / 2, size * 0.985, { pose, t: time, scale, facing, speed: clamp(Math.abs(p.vx) / 1500, 0, 1), tint: o.heroTint || undefined, flash: p.flash });
      hs.tex.needsUpdate = true;
    }
    const hgt = 1.35;
    hs.sprite.scale.set(hgt * 0.8, hgt, 1);
    const top = this.paddles[0]?.style === 'log' ? 0.22 : this.paddles[0]?.style === 'cushion' ? 0.2 : 0.16;
    hs.sprite.position.set(wx(p.x), top + 0.08 * p.squash * -1, wz(p.y + p.h / 2) + 0.02);
    hs.sprite.material.rotation = -clamp(p.vx / 9000, -0.12, 0.12);
    this.heroShadow.position.set(wx(p.x), 0.004, wz(p.y + p.h / 2) + 0.05);
    this.heroShadow.scale.set(p.w * S * 1.1, 1, 0.5);
  }

  private updateBalls(s: GameState, time: number, o: RenderOptions): void {
    const q = QUALITY[o.quality];
    while (this.balls.length < s.balls.length) {
      const mesh = new THREE.Mesh(this.ballGeo, this.ballMat);
      mesh.castShadow = true;
      const ghost = new THREE.Mesh(this.ballGeo, this.ghostMat);
      ghost.renderOrder = 20;
      const halo = new THREE.Sprite(this.haloMat);
      halo.renderOrder = 6;
      this.scene.add(mesh, ghost, halo);
      this.balls.push({ mesh, ghost, halo });
    }
    this.trails.begin();
    const tc = this.tmpC;
    for (let i = 0; i < this.balls.length; i++) {
      const rig = this.balls[i];
      const b = s.balls[i];
      const vis = !!b;
      rig.mesh.visible = rig.ghost.visible = rig.halo.visible = vis;
      if (!b) continue;
      const r = (b.r || 11) / 11;
      const y = (b.r || 11) * S + (b.captive ? 0.05 : 0.02);
      rig.mesh.position.set(wx(b.x), y, wz(b.y));
      rig.mesh.scale.setScalar(r);
      rig.mesh.material = b.fire ? this.fireMat : this.ballMat;
      rig.mesh.rotation.x += b.vy * 0.0004;
      rig.mesh.rotation.z -= b.vx * 0.0004;
      rig.ghost.position.copy(rig.mesh.position);
      rig.ghost.scale.setScalar(r);
      rig.halo.position.copy(rig.mesh.position);
      rig.halo.material = b.fire ? this.fireHaloMat : this.haloMat;
      const hs = (b.fire ? 0.8 : 0.55) * r * (1 + (b.fire ? 0.1 * Math.sin(time * 20) : 0));
      rig.halo.scale.set(hs, hs, 1);
      // trail
      if (q.particles > 0 && b.trail && b.trail.length) {
        tc.copy(col(b.fire ? '#ff7a1a' : o.theme.ball || '#bfe8ff'));
        const n = b.trail.length;
        for (let k = 0; k < n; k++) {
          const pt = b.trail[k];
          const a = (k + 1) / (n + 1);
          const f = b.fire ? a : a * 0.6;
          this.trails.push(wx(pt.x), y, wz(pt.y), tc, f * 0.8, (b.r || 11) * S * (b.fire ? 3.2 : 2.2) * (0.4 + 0.6 * a));
        }
      }
    }
    this.trails.end();
  }

  private updateCapsules(s: GameState, time: number): void {
    while (this.capsules.length < s.capsules.length) {
      const m = new THREE.Mesh(this.capGeo, this.capMats.get('expand')!);
      m.castShadow = true;
      this.scene.add(m);
      this.capsules.push(m);
    }
    for (let i = 0; i < this.capsules.length; i++) {
      const m = this.capsules[i];
      const c = s.capsules[i];
      m.visible = !!c;
      if (!c) continue;
      m.material = this.capMats.get(c.kind) ?? m.material;
      m.position.set(wx(c.x), 0.2 + Math.sin(time * 4 + c.id) * 0.03, wz(c.y));
      m.rotation.set((c.spin || 0) + time * 4, 0, Math.sin(time * 2 + c.id) * 0.08);
    }
  }

  private updateLasers(s: GameState): void {
    while (this.lasers.length < s.lasers.length) {
      const m = new THREE.Mesh(this.laserGeo, this.laserMat);
      this.scene.add(m);
      this.lasers.push(m);
    }
    for (let i = 0; i < this.lasers.length; i++) {
      const m = this.lasers[i];
      const l = s.lasers[i];
      m.visible = !!l;
      if (l) m.position.set(wx(l.x), 0.2, wz(l.y));
    }
  }

  private updateEnemies(s: GameState, time: number): void {
    const size = QUALITY[this.quality].sprite >> 1;
    while (this.enemies.length < s.enemies.length) {
      const cs = new CanvasSprite(size, 1);
      cs.sprite.center.set(0.5, 0.5);
      cs.sprite.renderOrder = 2;
      this.scene.add(cs.sprite);
      this.enemies.push(cs);
    }
    const fps = QUALITY[this.quality].spriteFps * 0.7;
    for (let i = 0; i < this.enemies.length; i++) {
      const cs = this.enemies[i];
      const e = s.enemies[i];
      cs.sprite.visible = !!e && e.alive;
      if (!e || !e.alive) continue;
      if (time - cs.lastPaint >= 1 / fps || cs.key !== e.kind + e.id) {
        cs.lastPaint = time;
        cs.key = e.kind + e.id;
        const g = cs.ctx;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, cs.c.width, cs.c.height);
        drawCharacter(g, e.kind, cs.c.width / 2, cs.c.height / 2, { pose: 'fly', t: time + e.id, scale: (cs.c.height * 0.85) / 64, facing: e.vx >= 0 ? 1 : -1 });
        cs.tex.needsUpdate = true;
      }
      const sz = Math.max(0.5, (e.r || 22) * 2.4 * S);
      cs.sprite.scale.set(sz, sz, 1);
      cs.sprite.position.set(wx(e.x), 0.35 + Math.sin(time * 3 + e.id) * 0.05, wz(e.y));
    }
  }

  private updateBoss(s: GameState, time: number): void {
    const b: Boss | null = s.boss;
    const cs = this.boss;
    cs.sprite.visible = !!b;
    this.bossShadow.visible = !!b;
    for (const k of PROJ_KINDS) for (const m of this.projectiles[k]) m.visible = false;
    if (!b) return;
    const q = QUALITY[this.quality];
    const size = q.boss;
    if (cs.c.height !== size) {
      cs.c.height = size;
      cs.c.width = Math.round(size * 1.2);
      cs.tex.dispose();
    }
    if (time - cs.lastPaint >= 1 / q.spriteFps || cs.lastPaint < 0) {
      cs.lastPaint = time;
      const g = cs.ctx;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cs.c.width, cs.c.height);
      const scale = (size * 0.92) / characterHeight(b.id);
      const facing: 1 | -1 = b.vx < -5 ? -1 : 1;
      drawCharacter(g, b.id, cs.c.width / 2, size * 0.98, { pose: bossPose(b), t: time, scale, facing, flash: b.flash });
      // angry aura in later phases
      cs.tex.needsUpdate = true;
    }
    let lift = 0;
    let x = b.x;
    if (b.state === 'enter') lift = (1 - Math.min(1, b.stateT / 1.2)) * 3;
    if (b.state === 'defeat') {
      lift = -(Math.max(0, b.stateT - 0.6) ** 2) * 2.2;
      x += Math.sin(b.stateT * 20) * 6 * Math.max(0, 1 - b.stateT);
    }
    const hgt = b.h * 1.08 * S * 1.25;
    cs.sprite.scale.set(hgt * 1.2, hgt, 1);
    cs.sprite.position.set(wx(x), Math.max(-1, lift), wz(b.y + b.h));
    this.bossShadow.position.set(wx(x), 0.004, wz(b.y + b.h) - 0.05);
    this.bossShadow.scale.set(b.w * S * 1.1, 1, 0.8);
    // projectiles
    const used: Record<Projectile['kind'], number> = { pin: 0, yarn: 0, book: 0, banana: 0, coconut: 0, note: 0 };
    for (const pr of b.projectiles) {
      const list = this.projectiles[pr.kind];
      const i = used[pr.kind]++;
      if (!list[i]) {
        const m = new THREE.Mesh(this.projGeos[pr.kind], this.projMats[pr.kind]);
        m.castShadow = true;
        this.scene.add(m);
        list.push(m);
      }
      const m = list[i];
      m.visible = true;
      const k = (pr.r || 14) / 14;
      m.scale.setScalar(k * 2);
      m.position.set(wx(pr.x), 0.3, wz(pr.y));
      m.rotation.set(pr.kind === 'pin' ? Math.PI / 2 : 0, pr.rot, pr.kind === 'pin' ? pr.rot : 0);
      if (pr.kind === 'note') m.rotation.set(-0.9, 0, 0);
    }
  }

  private updateParticles(s: GameState, time: number, o: RenderOptions): void {
    const cap = QUALITY[o.quality].particles;
    let shards = 0;
    let flakes = 0;
    let texts = 0;
    const m4 = this.tmpM;
    const pos = this.tmpV;
    const sc = this.tmpS;
    const q = this.tmpQ;
    const e = this.tmpE;
    let n = 0;
    for (const p of s.particles as Particle[]) {
      if (n++ > cap) break;
      const life = clamp(p.life / Math.max(0.001, p.maxLife), 0, 1);
      const age = 1 - life;
      const y = 0.2 + age * (1 - age) * 2.2 + (p.kind === 'smoke' || p.kind === 'bubble' ? age * 0.6 : 0);
      const x = wx(p.x);
      const z = wz(p.y);
      switch (p.kind) {
        case 'shard': {
          if (shards >= this.shardMesh.count + 600) break;
          pos.set(x, Math.max(0.03, y * 0.7), z);
          e.set(p.rot + time * 2, p.rot * 1.3, p.rot * 0.7);
          q.setFromEuler(e);
          const k = Math.max(0.02, p.size * S * (0.4 + life * 0.6));
          sc.set(k, k * 0.6, k * 0.8);
          m4.compose(pos, q, sc);
          if (shards < 600) {
            this.shardMesh.setMatrixAt(shards, m4);
            this.shardMesh.setColorAt(shards, col(p.color || '#ffffff'));
            shards++;
          }
          break;
        }
        case 'confetti':
        case 'feather':
        case 'leaf': {
          if (flakes >= 600) break;
          pos.set(x, y + 0.1, z);
          e.set(p.rot * 1.7 + time * 3, p.rot, p.rot * 0.5 + time);
          q.setFromEuler(e);
          const k = Math.max(0.03, p.size * S * (p.kind === 'confetti' ? 1 : 1.6));
          sc.set(k, k, k);
          m4.compose(pos, q, sc);
          this.flakeMesh.setMatrixAt(flakes, m4);
          this.flakeMesh.setColorAt(flakes, col(p.color || '#ffffff'));
          flakes++;
          break;
        }
        case 'text': {
          if (texts >= 10) break;
          let ts = this.texts[texts];
          if (!ts) {
            ts = new CanvasSprite(80, 6);
            ts.sprite.center.set(0.5, 0.5);
            ts.sprite.renderOrder = 30;
            ts.sprite.material.depthTest = false;
            this.scene.add(ts.sprite);
            this.texts.push(ts);
          }
          const key = `${p.text}|${p.color}`;
          if (ts.key !== key) {
            ts.key = key;
            const g = ts.ctx;
            g.clearRect(0, 0, ts.c.width, ts.c.height);
            const fs = Math.min(56, (ts.c.width * 0.92) / Math.max(1, (p.text ?? "").length * 0.62));
            g.font = `900 ${fs.toFixed(0)}px system-ui, "Segoe UI", sans-serif`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.lineWidth = 8;
            g.strokeStyle = 'rgba(0,0,0,0.75)';
            g.strokeText(p.text ?? "", ts.c.width / 2, ts.c.height / 2);
            g.fillStyle = p.color || '#fff';
            g.fillText(p.text ?? "", ts.c.width / 2, ts.c.height / 2);
            ts.tex.needsUpdate = true;
          }
          ts.sprite.visible = true;
          ts.sprite.material.opacity = Math.min(1, life * 2);
          const k = Math.max(0.3, (p.size || 24) * S * 1.6);
          ts.sprite.scale.set(k * 6, k, 1);
          ts.sprite.position.set(x, 0.6 + age * 0.6, z);
          texts++;
          break;
        }
        default: {
          const c = col(p.color || '#ffffff');
          const a = p.kind === 'smoke' ? life * 0.25 : life;
          const size = Math.max(0.04, p.size * S * (p.kind === 'star' ? 4 : p.kind === 'smoke' ? 5 : 3));
          this.sparks.push(x, y, z, c, a, size);
        }
      }
    }
    this.sparks.end();
    this.shardMesh.count = shards;
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.shardMesh.instanceColor) this.shardMesh.instanceColor.needsUpdate = true;
    this.flakeMesh.count = flakes;
    this.flakeMesh.instanceMatrix.needsUpdate = true;
    if (this.flakeMesh.instanceColor) this.flakeMesh.instanceColor.needsUpdate = true;
    for (let i = texts; i < this.texts.length; i++) this.texts[i].sprite.visible = false;
  }
}

function brickMat(k: BrickKind): string {
  switch (k) {
    case 'metal':
      return 'metal';
    case 'gold':
      return 'gold';
    case 'ice':
      return 'ice';
    case 'jelly':
      return 'jelly';
    case 'captive':
      return 'glass';
    default:
      return 'plastic';
  }
}

