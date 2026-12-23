/**
 * Interactive 3D Air Production Unit (APU) Digital Twin — Three.js ESM
 * Visualizes live MetroPT-3 sensor telemetry across physical compressor assemblies.
 */
import * as THREE from '/static/vendor/three.module.min.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export class APUDigitalTwin {
  constructor(stageEl, { onHoverPart, onLeavePart } = {}) {
    this.stage = stageEl;
    this.onHoverPart = onHoverPart || (() => {});
    this.onLeavePart = onLeavePart || (() => {});
    this.destroyed = false;
    this.hoveredKey = null;
    this.interactive = [];
    this.partData = {};

    // Target telemetry state (smoothly interpolated in animation loop)
    this.target = {
      tp2: 1.37,
      tp3: 8.98,
      h1: 7.57,
      dv: 0.06,
      oil: 62.6,
      motor: 2.05,
      load_pct: 16.1,
      oil_lvl: 90.4,
      caudal: 93.7,
      lps: 0,
      health: 80,
      label: 'AGGREGATE',
    };
    this.current = { ...this.target };

    // Camera orbit state with smooth damping
    this.theta = 0.62;
    this.phi = 1.04;
    this.radius = 8.4;
    this.targetTheta = this.theta;
    this.targetPhi = this.phi;
    this.targetRadius = this.radius;
    this.isDragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.idleTimer = 0;

    // Theme flag
    this.isDark = document.documentElement.getAttribute('data-theme') === 'dark';

    // Pointer raycasting
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2(-10, -10);

    try {
      this._init();
    } catch (err) {
      console.warn('Three.js Digital Twin initialization failed:', err);
      const fb = document.getElementById('twinFallback');
      if (fb) fb.style.display = 'flex';
    }
  }

  _init() {
    const w = this.stage.clientWidth || 640;
    const h = this.stage.clientHeight || 340;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 60);
    this._updateCamera();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.stage.insertBefore(this.renderer.domElement, this.stage.firstChild);

    // Lighting — soft industrial studio rig
    this.hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 1.15);
    this.scene.add(this.hemi);

    this.keyLight = new THREE.DirectionalLight(0xfffaf0, 1.8);
    this.keyLight.position.set(5.5, 8.5, 6.0);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 22;
    const d = 5.5;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.radius = 4;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x7dd3fc, 0.9);
    this.rimLight.position.set(-6, 4.5, -5);
    this.scene.add(this.rimLight);

    this.fillLight = new THREE.PointLight(0xffffff, 0.45, 20);
    this.fillLight.position.set(0, 2.2, 5.5);
    this.scene.add(this.fillLight);

    // Build ground shadow plane
    const floorGeo = new THREE.PlaneGeometry(26, 26);
    const floorMat = new THREE.ShadowMaterial({ opacity: 0.14 });
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.92;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    // Subtle precision reference grid ring on floor
    this.gridRing = new THREE.Mesh(
      new THREE.RingGeometry(3.45, 3.48, 72),
      new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.16, side: THREE.DoubleSide })
    );
    this.gridRing.rotation.x = -Math.PI / 2;
    this.gridRing.position.y = -0.91;
    this.scene.add(this.gridRing);

    this.gridInner = new THREE.Mesh(
      new THREE.RingGeometry(2.35, 2.37, 64),
      new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.1, side: THREE.DoubleSide })
    );
    this.gridInner.rotation.x = -Math.PI / 2;
    this.gridInner.position.y = -0.91;
    this.scene.add(this.gridInner);

    // Root APU group
    this.apu = new THREE.Group();
    this.apu.position.y = -0.1;
    this.scene.add(this.apu);

    this._buildAPU();
    this.setTheme(this.isDark);
    this._bindEvents();

    this.clock = new THREE.Clock();
    this._animate();
  }

  _registerPart(mesh, key) {
    mesh.userData.partKey = key;
    this.interactive.push(mesh);
  }

  _buildAPU() {
    // Shared materials
    this.matFrame = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.55, roughness: 0.42 });
    this.matAluminum = new THREE.MeshStandardMaterial({ color: 0xdbe3ec, metalness: 0.72, roughness: 0.28 });
    this.matSteel = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.82, roughness: 0.26 });
    this.matCopper = new THREE.MeshStandardMaterial({ color: 0xc27d4a, metalness: 0.82, roughness: 0.3 });
    this.matRubber = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.05, roughness: 0.88 });

    // 1. Anodized Base Skid
    const skid = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.18, 2.6), this.matFrame);
    skid.position.y = -0.6;
    skid.castShadow = true;
    skid.receiveShadow = true;
    this.apu.add(skid);

    const railTrim = new THREE.Mesh(new THREE.BoxGeometry(5.24, 0.04, 2.64), this.matSteel);
    railTrim.position.y = -0.5;
    this.apu.add(railTrim);

    // 4 Rubber isolation mounts
    const footGeo = new THREE.CylinderGeometry(0.16, 0.19, 0.14, 16);
    [[-2.2, -0.75, -0.95], [2.2, -0.75, -0.95], [-2.2, -0.75, 0.95], [2.2, -0.75, 0.95]].forEach(([x, y, z]) => {
      const foot = new THREE.Mesh(footGeo, this.matRubber);
      foot.position.set(x, y, z);
      foot.castShadow = true;
      this.apu.add(foot);
    });

    // 2. Three-Phase Electric Motor (left-front)
    this.motorGroup = new THREE.Group();
    this.motorGroup.position.set(-1.68, 0.05, 0.42);
    this.apu.add(this.motorGroup);

    this.matMotorBody = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.62, roughness: 0.38 });
    const motorBody = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1.15, 28), this.matMotorBody);
    motorBody.rotation.z = Math.PI / 2;
    motorBody.castShadow = true;
    this._registerPart(motorBody, 'motor');
    this.motorGroup.add(motorBody);

    // Cooling fins
    for (let i = -4; i <= 4; i++) {
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.545, 0.545, 0.032, 28), this.matFrame);
      fin.rotation.z = Math.PI / 2;
      fin.position.x = i * 0.1;
      fin.castShadow = true;
      this._registerPart(fin, 'motor');
      this.motorGroup.add(fin);
    }

    // End bell & terminal box
    const termBox = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.34), this.matFrame);
    termBox.position.set(0, 0.58, 0);
    termBox.castShadow = true;
    this._registerPart(termBox, 'motor');
    this.motorGroup.add(termBox);

    // Motor mount cradle
    const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.22, 0.68), this.matFrame);
    cradle.position.set(0, -0.45, 0);
    this.motorGroup.add(cradle);

    // Spinning cooling fan rotor (end cap)
    this.fanGroup = new THREE.Group();
    this.fanGroup.position.set(-0.62, 0, 0);
    this.motorGroup.add(this.fanGroup);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.14, 16), this.matAluminum);
    hub.rotation.z = Math.PI / 2;
    this.fanGroup.add(hub);

    const bladeGeo = new THREE.BoxGeometry(0.03, 0.36, 0.09);
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Mesh(bladeGeo, this.matAluminum);
      const a = (i / 6) * Math.PI * 2;
      b.position.set(0, Math.cos(a) * 0.23, Math.sin(a) * 0.23);
      b.rotation.x = a;
      b.rotation.y = 0.28;
      this.fanGroup.add(b);
    }

    // Fan status ring
    this.matMotorRing = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x0284c7,
      emissiveIntensity: 0.4,
      metalness: 0.3,
      roughness: 0.3,
    });
    const mRing = new THREE.Mesh(new THREE.TorusGeometry(0.51, 0.025, 12, 36), this.matMotorRing);
    mRing.rotation.y = Math.PI / 2;
    mRing.position.x = -0.58;
    this.motorGroup.add(mRing);

    // 3. Compressor Head (TP2 stage, right next to motor)
    this.compGroup = new THREE.Group();
    this.compGroup.position.set(-0.52, 0.05, 0.42);
    this.apu.add(this.compGroup);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.56, 16), this.matSteel);
    shaft.rotation.z = Math.PI / 2;
    shaft.position.x = -0.45;
    this.compGroup.add(shaft);

    const compBlock = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.78, 0.84), this.matAluminum);
    compBlock.castShadow = true;
    compBlock.receiveShadow = true;
    this._registerPart(compBlock, 'tp2');
    this.compGroup.add(compBlock);

    const compHead = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.22, 0.72), this.matFrame);
    compHead.position.y = 0.48;
    compHead.castShadow = true;
    this._registerPart(compHead, 'tp2');
    this.compGroup.add(compHead);

    // TP2 illuminated gauge bezel
    this.matTp2Ring = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    const tp2Gauge = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 24), this.matFrame);
    tp2Gauge.rotation.x = Math.PI / 2;
    tp2Gauge.position.set(0, 0.18, 0.45);
    this.compGroup.add(tp2Gauge);

    const tp2Face = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.09, 24), this.matTp2Ring);
    tp2Face.rotation.x = Math.PI / 2;
    tp2Face.position.set(0, 0.18, 0.455);
    this._registerPart(tp2Face, 'tp2');
    this.compGroup.add(tp2Face);

    const compBase = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.18, 0.9), this.matFrame);
    compBase.position.y = -0.45;
    this.compGroup.add(compBase);

    // 4. Oil Sump & Thermal Sight Gauge (front center)
    this.oilGroup = new THREE.Group();
    this.oilGroup.position.set(-0.52, -0.32, 0.94);
    this.apu.add(this.oilGroup);

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.28,
      roughness: 0.08,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      depthWrite: false,
    });

    const sightGlass = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.46, 20), glassMat);
    this._registerPart(sightGlass, 'oil');
    this.oilGroup.add(sightGlass);

    this.matOilLiquid = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0xd97706,
      emissiveIntensity: 0.25,
      roughness: 0.2,
      metalness: 0.15,
    });
    this.oilLiquid = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.4, 20), this.matOilLiquid);
    this.oilLiquid.position.y = -0.01;
    this._registerPart(this.oilLiquid, 'oil');
    this.oilGroup.add(this.oilLiquid);

    const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 20), this.matCopper);
    capTop.position.y = 0.24;
    this.oilGroup.add(capTop);
    const capBot = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 20), this.matCopper);
    capBot.position.y = -0.24;
    this.oilGroup.add(capBot);

    // 5. Cyclonic Separator Filter (H1)
    this.sepGroup = new THREE.Group();
    this.sepGroup.position.set(0.32, 0.12, 0.56);
    this.apu.add(this.sepGroup);

    const sepCap = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.22, 24), this.matFrame);
    sepCap.position.y = 0.36;
    sepCap.castShadow = true;
    this._registerPart(sepCap, 'h1');
    this.sepGroup.add(sepCap);

    this.matH1Core = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.3,
      roughness: 0.25,
    });
    const sepCore = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.08, 0.48, 20), this.matH1Core);
    sepCore.position.y = -0.02;
    this._registerPart(sepCore, 'h1');
    this.sepGroup.add(sepCore);

    const sepBowl = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.15, 0.56, 24), glassMat);
    sepBowl.position.y = -0.02;
    this._registerPart(sepBowl, 'h1');
    this.sepGroup.add(sepBowl);

    // 6. Twin Air-Drying Towers (DV_pressure & Towers)
    this.towersGroup = new THREE.Group();
    this.towersGroup.position.set(0.62, 0.34, -0.58);
    this.apu.add(this.towersGroup);

    this.matTowerA = new THREE.MeshStandardMaterial({
      color: 0xd8e1eb,
      emissive: 0x0284c7,
      emissiveIntensity: 0.08,
      metalness: 0.68,
      roughness: 0.28,
    });
    this.matTowerB = new THREE.MeshStandardMaterial({
      color: 0xd8e1eb,
      emissive: 0x0284c7,
      emissiveIntensity: 0.02,
      metalness: 0.68,
      roughness: 0.28,
    });

    [-0.36, 0.36].forEach((ox, idx) => {
      const mat = idx === 0 ? this.matTowerA : this.matTowerB;
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 1.56, 28), mat);
      col.position.x = ox;
      col.castShadow = true;
      col.receiveShadow = true;
      this._registerPart(col, 'dv');
      this.towersGroup.add(col);

      const capT = new THREE.Mesh(new THREE.SphereGeometry(0.28, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), this.matCopper);
      capT.position.set(ox, 0.78, 0);
      capT.castShadow = true;
      this._registerPart(capT, 'dv');
      this.towersGroup.add(capT);

      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.09, 28), this.matFrame);
      band.position.set(ox, -0.68, 0);
      this.towersGroup.add(band);
    });

    const towerManifold = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.16, 0.36), this.matFrame);
    towerManifold.position.set(0, -0.78, 0);
    towerManifold.castShadow = true;
    this.towersGroup.add(towerManifold);

    // 7. Main Pressurized Air Reservoir (TP3 / Reservoirs)
    this.resGroup = new THREE.Group();
    this.resGroup.position.set(1.68, 0.18, 0.15);
    this.apu.add(this.resGroup);

    const tankBody = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 1.55, 32), this.matAluminum);
    tankBody.rotation.x = Math.PI / 2;
    tankBody.castShadow = true;
    tankBody.receiveShadow = true;
    this._registerPart(tankBody, 'tp3');
    this.resGroup.add(tankBody);

    // Rounded end caps
    [-0.775, 0.775].forEach((oz) => {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.62, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), this.matAluminum);
      cap.rotation.x = oz > 0 ? Math.PI / 2 : -Math.PI / 2;
      cap.position.z = oz;
      cap.castShadow = true;
      this._registerPart(cap, 'tp3');
      this.resGroup.add(cap);
    });

    // Illuminated pressure band around tank center
    this.matResBand = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x0284c7,
      emissiveIntensity: 0.62,
      roughness: 0.22,
      metalness: 0.2,
    });
    const bandCenter = new THREE.Mesh(new THREE.CylinderGeometry(0.635, 0.635, 0.16, 36), this.matResBand);
    bandCenter.rotation.x = Math.PI / 2;
    this._registerPart(bandCenter, 'tp3');
    this.resGroup.add(bandCenter);

    // Tank saddles
    [-0.48, 0.48].forEach((oz) => {
      const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.45, 0.14), this.matFrame);
      saddle.position.set(0, -0.5, oz);
      saddle.castShadow = true;
      this.resGroup.add(saddle);
    });

    // 8. Pneumatic Copper Piping (CatmullRomCurve3) + Animated Airflow Pulse Beads
    this.flowCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.52, 0.56, 0.42),
      new THREE.Vector3(-0.1, 0.78, 0.5),
      new THREE.Vector3(0.32, 0.52, 0.56),
      new THREE.Vector3(0.32, 0.92, -0.1),
      new THREE.Vector3(0.26, 1.24, -0.58),
      new THREE.Vector3(0.98, 1.24, -0.58),
      new THREE.Vector3(1.48, 0.92, -0.2),
      new THREE.Vector3(1.68, 0.78, 0.15),
    ]);
    const pipeGeo = new THREE.TubeGeometry(this.flowCurve, 64, 0.042, 10, false);
    const pipeMesh = new THREE.Mesh(pipeGeo, this.matCopper);
    pipeMesh.castShadow = true;
    this.apu.add(pipeMesh);

    // Secondary oil return line
    const oilCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-1.1, 0.1, 0.42),
      new THREE.Vector3(-0.98, -0.35, 0.72),
      new THREE.Vector3(-0.52, -0.32, 0.94),
    ]);
    this.apu.add(new THREE.Mesh(new THREE.TubeGeometry(oilCurve, 24, 0.025, 8, false), this.matCopper));

    // Airflow pulse beads
    this.beadCount = 12;
    this.matBead = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.92 });
    const beadGeo = new THREE.SphereGeometry(0.068, 12, 12);
    this.beads = [];
    for (let i = 0; i < this.beadCount; i++) {
      const m = new THREE.Mesh(beadGeo, this.matBead);
      this.apu.add(m);
      this.beads.push({ mesh: m, t: i / this.beadCount });
    }

    // Populate initial part descriptions
    this._refreshPartData();
  }

  _refreshPartData() {
    const c = this.current;
    this.partData = {
      motor: {
        name: 'Motor & Drive (Motor_current)',
        val: `${c.motor.toFixed(2)} A`,
        desc: `Load duty cycle: ${c.load_pct.toFixed(1)}% active`,
      },
      tp2: {
        name: 'Compressor Head (TP2)',
        val: `${c.tp2.toFixed(2)} bar`,
        desc: c.tp2 > 5 ? 'Under active compression load' : 'Unloaded / standby stage',
      },
      h1: {
        name: 'Cyclonic Separator (H1)',
        val: `${c.h1.toFixed(2)} bar`,
        desc: 'Inversely tracks TP2 (r = −0.961)',
      },
      dv: {
        name: 'Twin Drying Towers (DV_pressure)',
        val: `${c.dv.toFixed(3)} bar`,
        desc: c.dv > 0.5 ? 'Elevated drop — air leak signature' : 'Normal tower regeneration drop',
      },
      tp3: {
        name: 'Main Air Reservoir (TP3)',
        val: `${c.tp3.toFixed(2)} bar`,
        desc: c.lps > 0 ? `${Math.round(c.lps)} LPS low-pressure triggers` : 'Nominal pneumatic pressure',
      },
      oil: {
        name: 'Oil Sump & Sight Gauge',
        val: `${c.oil.toFixed(1)} °C`,
        desc: `Oil_level signal: ${c.oil_lvl.toFixed(1)}% normal`,
      },
    };
  }

  setTelemetry(data) {
    this.target = { ...this.target, ...data };
  }

  resetCamera() {
    this.targetTheta = 0.62;
    this.targetPhi = 1.04;
    this.targetRadius = 8.4;
    this.idleTimer = 0;
  }

  setTheme(isDark) {
    this.isDark = isDark;
    if (!this.scene) return;
    if (isDark) {
      this.hemi.color.setHex(0xcbd5e1);
      this.hemi.groundColor.setHex(0x0f172a);
      this.hemi.intensity = 0.95;
      this.keyLight.intensity = 2.05;
      this.rimLight.intensity = 1.25;
      this.floor.material.opacity = 0.42;
      this.gridRing.material.opacity = 0.22;
      this.gridInner.material.opacity = 0.14;
      this.matAluminum.color.setHex(0x94a3b8);
      this.matFrame.color.setHex(0x1e2530);
    } else {
      this.hemi.color.setHex(0xf8fafc);
      this.hemi.groundColor.setHex(0x94a3b8);
      this.hemi.intensity = 1.2;
      this.keyLight.intensity = 1.85;
      this.rimLight.intensity = 0.85;
      this.floor.material.opacity = 0.13;
      this.gridRing.material.opacity = 0.18;
      this.gridInner.material.opacity = 0.11;
      this.matAluminum.color.setHex(0xdbe3ec);
      this.matFrame.color.setHex(0x273447);
    }
  }

  _updateCamera() {
    const x = this.radius * Math.sin(this.phi) * Math.sin(this.theta);
    const y = this.radius * Math.cos(this.phi);
    const z = this.radius * Math.sin(this.phi) * Math.cos(this.theta);
    this.camera.position.set(x, y, z);
    this.camera.lookAt(0.15, 0.05, 0);
  }

  _bindEvents() {
    const dom = this.renderer.domElement;

    this._onDown = (e) => {
      this.isDragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.idleTimer = 0;
    };

    this._onMove = (e) => {
      const rect = dom.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      if (this.isDragging) {
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        this.targetTheta -= dx * 0.0085;
        this.targetPhi = clamp(this.targetPhi - dy * 0.0065, 0.45, 1.38);
        this.idleTimer = 0;
      }
    };

    this._onUp = () => {
      this.isDragging = false;
    };

    this._onLeave = () => {
      this.isDragging = false;
      this.pointer.set(-10, -10);
      if (this.hoveredKey) {
        this.hoveredKey = null;
        this.onLeavePart();
      }
    };

    this._onWheel = (e) => {
      e.preventDefault();
      this.targetRadius = clamp(this.targetRadius + e.deltaY * 0.004, 5.2, 12.0);
      this.idleTimer = 0;
    };

    dom.addEventListener('pointerdown', this._onDown);
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    dom.addEventListener('pointerleave', this._onLeave);
    dom.addEventListener('wheel', this._onWheel, { passive: false });

    this._resizeObs = new ResizeObserver(() => {
      if (this.destroyed || !this.renderer) return;
      const w = this.stage.clientWidth;
      const h = this.stage.clientHeight;
      if (w < 10 || h < 10) return;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    });
    this._resizeObs.observe(this.stage);
  }

  _animate() {
    if (this.destroyed) return;
    requestAnimationFrame(() => this._animate());

    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;

    // Gentle idle camera breathing when not dragging
    this.idleTimer += dt;
    if (!this.isDragging && this.idleTimer > 2.2) {
      this.targetTheta += dt * 0.055;
    }

    // Damped orbit interpolation
    const damp = 1 - Math.exp(-dt * 8.0);
    this.theta = lerp(this.theta, this.targetTheta, damp);
    this.phi = lerp(this.phi, this.targetPhi, damp);
    this.radius = lerp(this.radius, this.targetRadius, damp);
    this._updateCamera();

    // Smoothly interpolate telemetry state
    const k = 1 - Math.exp(-dt * 6.0);
    for (const key of Object.keys(this.target)) {
      if (typeof this.target[key] === 'number') {
        this.current[key] = lerp(this.current[key], this.target[key], k);
      } else {
        this.current[key] = this.target[key];
      }
    }
    this._refreshPartData();

    const c = this.current;

    // Spin motor cooling fan based on real Motor_current / load
    const fanSpeed = 0.8 + (c.motor / 6.0) * 14.0;
    this.fanGroup.rotation.x += dt * fanSpeed;

    // Subtle mechanical vibration when heavy load
    const vib = (c.load_pct > 50 ? 0.008 : 0.002) * (c.motor / 6.0);
    this.compGroup.position.y = 0.05 + Math.sin(t * 48) * vib;

    // Reservoir pressure color (TP3 / LPS)
    const colNom = new THREE.Color(this.isDark ? 0x38bdf8 : 0x0284c7);
    const colWarn = new THREE.Color(0xf59e0b);
    const colCrit = new THREE.Color(0xef4444);
    const resColor = colNom.clone();
    if (c.lps > 20 || c.tp3 < 7.5) {
      resColor.lerp(colCrit, clamp((c.lps / 120) + (7.8 - c.tp3) * 0.4, 0, 1));
    } else if (c.tp3 < 8.4) {
      resColor.lerp(colWarn, clamp((8.4 - c.tp3) / 1.0, 0, 1));
    }
    const pulse = c.lps > 15 ? 0.6 + 0.55 * Math.sin(t * 7.0) : 0.5 + 0.14 * Math.sin(t * 2.4);
    this.matResBand.color.copy(resColor);
    this.matResBand.emissive.copy(resColor);
    this.matResBand.emissiveIntensity = pulse;
    this.matMotorRing.color.copy(c.load_pct > 65 ? colWarn : colNom);
    this.matMotorRing.emissive.copy(c.load_pct > 65 ? colWarn : colNom);

    // Oil temperature hue + sight gauge level (Oil_level)
    const oilRatio = clamp((c.oil - 54) / 26, 0, 1);
    const oilCol = new THREE.Color(0x0ea5e9).lerp(new THREE.Color(0xf59e0b), clamp(oilRatio * 1.3, 0, 1));
    if (c.oil > 72) oilCol.lerp(new THREE.Color(0xef4444), clamp((c.oil - 72) / 14, 0, 1));
    this.matOilLiquid.color.copy(oilCol);
    this.matOilLiquid.emissive.copy(oilCol);
    this.matOilLiquid.emissiveIntensity = 0.25 + oilRatio * 0.65;
    const lvlScale = clamp(c.oil_lvl / 100, 0.12, 1.0);
    this.oilLiquid.scale.y = lvlScale;
    this.oilLiquid.position.y = -0.2 + lvlScale * 0.2;

    // Drying towers DV_pressure leak glow
    const leakRatio = clamp(c.dv / 1.2, 0, 1);
    const baseTower = new THREE.Color(this.isDark ? 0x64748b : 0xd8e1eb);
    const towerEm = leakRatio > 0.25 ? colWarn : colNom;
    const alt = 0.5 + 0.5 * Math.sin(t * 2.2);
    this.matTowerA.color.copy(baseTower).lerp(colWarn, leakRatio * 0.35);
    this.matTowerB.color.copy(baseTower).lerp(colWarn, leakRatio * 0.35);
    this.matTowerA.emissive.copy(towerEm);
    this.matTowerB.emissive.copy(towerEm);
    this.matTowerA.emissiveIntensity = leakRatio > 0.25 ? 0.25 + leakRatio * 0.55 : 0.04 + alt * 0.16;
    this.matTowerB.emissiveIntensity = leakRatio > 0.25 ? 0.25 + leakRatio * 0.55 : 0.04 + (1 - alt) * 0.16;

    // Airflow pulse beads along pipe (speed scales with load & caudal)
    const flowActive = c.caudal > 30 ? 1 : 0.25;
    const beadSpeed = (0.08 + (c.load_pct / 100) * 0.42) * flowActive;
    this.matBead.color.copy(leakRatio > 0.3 ? colWarn : colNom);
    this.matBead.opacity = flowActive > 0.5 ? 0.88 : 0.22;
    for (const b of this.beads) {
      b.t = (b.t + dt * beadSpeed) % 1;
      const p = this.flowCurve.getPointAt(b.t);
      b.mesh.position.copy(p);
    }

    // Raycast hover detection
    if (!this.isDragging && this.pointer.x > -2) {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(this.interactive, false);
      if (hits.length > 0) {
        const key = hits[0].object.userData.partKey;
        if (key && key !== this.hoveredKey) {
          this.hoveredKey = key;
          this.onHoverPart(key, this.partData[key]);
        } else if (key && this.hoveredKey === key) {
          this.onHoverPart(key, this.partData[key]);
        }
      } else if (this.hoveredKey) {
        this.hoveredKey = null;
        this.onLeavePart();
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  destroy() {
    this.destroyed = true;
    if (this._resizeObs) this._resizeObs.disconnect();
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    if (this.renderer) this.renderer.dispose();
  }
}
