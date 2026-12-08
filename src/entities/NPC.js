import * as THREE from 'three';
import { Character } from './Character.js';
import { NPCS, makeCamper, TOKEN_LINES, NUT_LINES } from './npcData.js';
import { VOLUNTEERS } from './volunteers.js';
import { EXTRA_LINES, PROGRESS_LINES, OWN_VOICE } from './moreLines.js';
import { heightAt } from '../world/Height.js';
import { L } from '../i18n.js';
import { STATE_LINES } from '../quests/Events.js';
import { AREAS } from '../world/layout.js';

function inPolyXZ(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

const TALK_RANGE = 3;

function markerTexture(ch, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = color;
  ctx.strokeStyle = '#3a2500';
  ctx.lineWidth = 10;
  ctx.font = 'bold 110px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeText(ch, 64, 70);
  ctx.fillText(ch, 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const MARKERS = {};
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const DANCE_MOVES = ['bounce', 'pump', 'handsup', 'twist', 'flow', 'headbang', 'jump', 'sidestep', 'robot'];
const DANCE_ROBOT = [ // [left hand, right hand] per beat
  [[0.55, 1.45, 0.3], [-0.3, 1.0, 0.35]],
  [[0.3, 1.0, 0.35], [-0.55, 1.45, 0.3]],
  [[0.3, 1.9, 0.15], [-0.3, 1.0, 0.35]],
  [[0.5, 1.2, 0.4], [-0.5, 1.2, 0.4]],
];

// quick greetings when you walk past someone (NPC.greetReact)
const G = (de, en) => ({ de, en });
const GREET_HI = [G('Hey!', 'Hey!'), G('Na du?', 'Hey you!'), G('Moin!', 'Morning!'), G('Servus!', 'Hiya!'), G('Hi hi!', 'Hi hi!'), G('Yo!', 'Yo!'),
  G('Na, alles fit?', 'All good?'), G('Grüß dich!', 'Hello there!'), G('Ah, du! Hi!', 'Oh, you! Hi!'), G('Hallöchen!', 'Hellooo!'), G('Heyho!', 'Heyho!'), G('Na, fleißig?', 'Busy busy?')];
const GREET_PASSING = [G('Hey! Muss weiter!', 'Hey! Gotta go!'), G('Hi! Kann grad nicht, später!', 'Hi! Can\'t right now, later!'), G('Bin gleich wieder da!', 'Back in a sec!'),
  G('Hey, sorry, eilig!', 'Hey, sorry, in a hurry!'), G('Hi! Muss da rüber!', 'Hi! Need to get over there!'), G('Na? Bis gleich!', 'Hey! See you!')];
const GREET_BUSY = [G('Moment, bin grad dran!', 'One sec, I\'m on it!'), G('Keine Hand frei, sorry!', 'No hands free, sorry!'), G('Mmh. Hi.', 'Mmh. Hi.'),
  G('Gleich, gleich!', 'In a minute!'), G('Nicht jetzt, sonst verzähl ich mich!', 'Not now, I\'ll lose count!'), G('Hi! *hämmert weiter*', 'Hi! *keeps hammering*')];
const SOAP = {}; // shared soap bubble geometry & materials
// care lines are written for Franzi – use whoever actually helps (e.g. Delsin)
const helperLine = (line, helper) => {
  const n = helper?.def.name;
  if (!n || n === 'Franzi' || !line) return line;
  return { de: line.de.replaceAll('Franzi', n).replace(' mit Zöpfen', ''), en: line.en.replaceAll('Franzi', n).replace(' with pigtails', '') };
};

export class NPC {
  constructor(def, world, manager) {
    this.def = def;
    this.world = world;
    this.manager = manager;
    this.char = new Character(def.look);
    this.root = this.char.root;
    world.scene.add(this.root);

    const home = this.resolveSpot(def.home) || this.resolveSpot(def.route?.[0]) || new THREE.Vector3();
    if (def.offset) { home.x += def.offset[0]; home.z += def.offset[1]; }
    this.home = home;
    this.root.position.copy(home);
    this.root.rotation.y = Math.random() * Math.PI * 2;
    world.colliders.resolve(this.root.position, 0.4);

    this.target = null;
    this.wait = Math.random() * 3;
    this.routeIdx = 0;
    this.speed = def.behavior === 'runner' ? 7.5 : (def.speed || 1.6);
    this.talking = false;
    this.bubble = null;       // { text, t }
    this.chatterCD = 4 + Math.random() * 10;
    this.greeted = false;
    this.stuck = 0;
    this.state = 'idle';
    this.stateT = 0;
    this.task = null;         // external task: { pos, then(), arriveDist }

    if (!MARKERS['!']) { MARKERS['!'] = markerTexture('!', '#ffd21f'); MARKERS['?'] = markerTexture('?', '#7fe0ff'); MARKERS.red = markerTexture('!', '#ff3b30'); MARKERS.blue = markerTexture('!', '#3aa0ff'); MARKERS.fav = markerTexture('!', '#6fdc6a'); }
    this.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: MARKERS['!'], depthTest: false, fog: false }));
    this.marker.scale.set(0.9, 0.9, 0.9);
    this.marker.position.y = (def.look?.height || 1.8) + 0.75;
    this.marker.renderOrder = 10;
    this.marker.visible = false;
    this.root.add(this.marker);

    if (def.behavior === 'sitter') this.sitAt(this.home, this.resolveSpot(def.face || 'chill') || this.home);
    if (def.behavior === 'elusive') this.relocate(null);
  }

  resolveSpot(name) {
    if (name === 'camp_random') return this.manager?.randomCampSpot() || null;
    if (name === 'festival_random') return this.manager?.randomFestivalSpot() || null;
    const s = name && this.world.spots[name];
    return s ? s.clone() : null;
  }

  get position() { return this.root.position; }
  get name() { return this.def.name; }

  setMarker(kind) {
    if (!kind) { this.marker.visible = false; return; }
    this.marker.visible = true;
    this.marker.material.map = MARKERS[kind];
  }

  say(text, seconds = 4) {
    this.bubble = { text: L(text), t: seconds };
  }

  line() {
    // not registered yet: whatever they say, it's about your missing wristband
    const g = this.manager?.game;
    if (g && !g.registered && this.def.id !== 'jan' && this.def.id !== 'leo') return g.bandLine();
    const r = Math.random();
    if (this.def.tokenAsker && r < 0.2) return L(pick(TOKEN_LINES));
    if (this.def.id.startsWith('camper_') && r > 0.9 && !this.manager?.nutFound) return L(pick(NUT_LINES));
    // talk about what has just been built (once that job is done)
    if (g && r > 0.72) {
      const me = this.def.id;
      // generic lines (who = null) never come from the giver or the crew of that job: they talk about it in first person
      const mine = (q) => { const qd = g.quests.quests[q]; return qd?.giver === me || qd?.steps?.some((s) => s.build?.crew?.npcs?.includes(me)); };
      const met = (q) => (/^day\d$/.test(q) ? (g.days?.day || 1) >= +q[3] : g.quests.isDone(q));
      const prog = PROGRESS_LINES.filter(([q, who, , not]) => met(q) && (who ? who === me : !OWN_VOICE.includes(me) && !not?.includes(me) && !mine(q)));
      if (prog.length) { const own = prog.filter(([, who]) => who === this.def.id); return L(pick(own.length && Math.random() < 0.6 ? own : prog)[2]); }
    }
    // own lines that fit the moment (until / after a job, build day, day or night), never the same one twice in a row
    const all = [...this.def.lines, ...(EXTRA_LINES[this.def.id] || [])];
    const fitting = all.filter((l) => this.fits(l));
    const pool = fitting.length ? fitting : all;
    this._recent ||= [];
    const fresh = pool.filter((l) => !this._recent.includes(l));
    const line = pick(fresh.length ? fresh : pool);
    this._recent.push(line);
    if (this._recent.length > Math.min(4, pool.length - 1)) this._recent.shift();
    return L(line);
  }

  /** Does a line fit the game right now? Lines may carry until / after (quest id), minDay / maxDay, night (true / false). */
  fits(l) {
    const g = this.manager?.game;
    if (!g || typeof l !== 'object') return true;
    const qs = g.quests, day = g.days?.day || 1;
    const met = (q) => (/^day\d$/.test(q) ? day >= +q[3] : qs.isDone(q)); // 'day4' = from build day 4 on
    if (l.until && met(l.until)) return false;
    if (l.after && !met(l.after)) return false;
    if (l.minDay && day < l.minDay) return false;
    if (l.maxDay && day > l.maxDay) return false;
    if (l.night != null && !!g.days?.isNight !== l.night) return false;
    return true;
  }

  sitAt(seat, lookAt) {
    this.root.position.copy(seat);
    this.root.rotation.y = Math.atan2(lookAt.x - seat.x, lookAt.z - seat.z);
    this.char.setSitting(true);
    this.state = 'sit';
  }

  standUp() { this.char.setSitting(false); }

  // ----------------------------------------------------------------- movement helper
  /** Walk towards target; returns true when arrived. */
  walkTo(target, dt, speed = this.speed, anim = 'walk') {
    const p = this.root.position;
    const d = Math.hypot(target.x - p.x, target.z - p.z);
    if (d < 0.6) { this.nav = null; return true; }
    const goal = this.navGoal(target, d, dt);
    const dx = goal.x - p.x, dz = goal.z - p.z;
    const gd = Math.hypot(dx, dz) || 0.0001;
    const step = Math.min(gd, speed * dt);
    const bx = p.x, bz = p.z;
    p.x += (dx / gd) * step;
    p.z += (dz / gd) * step;
    this.world.colliders.resolve(p, 0.4);
    const moved = Math.hypot(p.x - bx, p.z - bz);
    if (moved < step * 0.3) {
      this.stuck += dt;
      // blocked: first ask for a proper path, only then report "stuck" to the behaviour
      if (this.stuck > 0.5 && this.nav && !this.nav.forced) { this.nav.forced = true; this.nav.check = 0; }
      if (this.stuck > 2) { this.stuck = 0; this.nav = null; return 'stuck'; }
    } else this.stuck = 0;
    this.char.turnTo(Math.atan2(dx, dz), dt, 8);
    if (this.ridingBike) {
      // on the bike: sitting pose, raised onto the saddle
      if (!this.char.sitting) { this.char.setSitting(true); this.char.sitBaseY = this.char.standY + 0.1; }
    } else this.char.play(anim, 0.2, { timeScale: anim === 'walk' ? speed / 1.6 * 0.9 : 1 });
    return false;
  }

  /** Next point to walk towards: the target itself if the way is free, else the next path corner. */
  navGoal(target, d, dt) {
    const grid = this.world.nav;
    if (!grid) return target;
    const p = this.root.position;
    let nv = this.nav;
    if (!nv || Math.hypot(nv.tx - target.x, nv.tz - target.z) > 1.5) {
      nv = this.nav = { tx: target.x, tz: target.z, path: null, i: 0, check: 0, forced: false };
    }
    nv.check -= dt;
    if (nv.check <= 0) {
      nv.check = nv.path ? 3 : 0.7;
      if (!nv.forced && grid.lineClear(p, target)) nv.path = null;
      else if (grid.budget > 0) {
        const t0 = performance.now();
        nv.path = grid.findPath(p, target);
        grid.budget -= performance.now() - t0;
        nv.i = 0;
        nv.forced = false;
        if (!nv.path) nv.check = 2.5; // unreachable: walk straight, try again later
      } else nv.check = 0; // no budget this frame
    }
    if (!nv.path) return target;
    // advance along the path; skip corners we already see past
    while (nv.i < nv.path.length - 1) {
      const c = nv.path[nv.i];
      const cd = Math.hypot(c.x - p.x, c.z - p.z);
      // a corner only counts as passed once the way to the next one is really free – otherwise people
      // cut the corner at a gate post and keep running into the fence next to it
      if (cd < 0.45 || (cd < 0.9 && grid.lineClear(p, nv.path[nv.i + 1]))) { nv.i++; continue; }
      break;
    }
    const last = nv.path[nv.path.length - 1];
    return nv.i >= nv.path.length - 1 ? target : nv.path[nv.i] || last;
  }

  pickWanderTarget(radius = this.def.radius || 5, center = this.home) {
    const nav = this.world.nav;
    let v;
    for (let k = 0; k < 8; k++) { // prefer points that aren't inside a wall or tent
      const a = Math.random() * Math.PI * 2, r = Math.random() * radius;
      v = new THREE.Vector3(center.x + Math.cos(a) * r, 0, center.z + Math.sin(a) * r);
      if (!nav || !nav.blockedAt(v.x, v.z)) break;
    }
    return v;
  }

  // ----------------------------------------------------------------- update
  update(t, dt, ctx) {
    const player = ctx.player;
    const p = this.root.position;
    const toPlayer = Math.hypot(player.position.x - p.x, player.position.z - p.z);
    this.toPlayer = toPlayer;

    if (this.bubble) { this.bubble.t -= dt; if (this.bubble.t <= 0) this.bubble = null; }

    // chatter when the player is around
    this.chatterCD -= dt;
    if (toPlayer < 11 && this.chatterCD <= 0 && !this.talking && !this.incident && this.def.behavior !== 'elusive') {
      const g = ctx.game;
      // only a few people talk at the same time around you
      if ((this.manager?.nearBubbles || 0) >= (g?.input?.touch ? 1 : 2) || g?.ui?.dialogOpen) { this.chatterCD = 4 + Math.random() * 6; } else {
        // not registered yet: everybody wants to see your wristband
        this.say(g && !g.registered && this.def.id !== 'jan' ? g.bandLine() : this.line());
        if (this.manager) this.manager.nearBubbles = (this.manager.nearBubbles || 0) + 1;
        this.chatterCD = this.def.behavior === 'sitter' ? 14 + Math.random() * 12 : 18 + Math.random() * 20;
      }
    }

    if (this.hidden) return;
    // passenger on the quad: sit behind the driver and ride along
    if (this.riding) {
      const q = this.riding;
      if (this.char.work) this.char.setWork(null);
      if (!this.char.sitting) this.char.setSitting(true);
      if (this.rideSeat) { // a seat on the trailer bench
        q.body.updateMatrixWorld(true);
        this.rideSeat.getWorldPosition(this.root.position);
        if (this.tipping) { this.runTipping(dt); return; }
      } else {
        const back = new THREE.Vector3(0, 0, -0.62).applyAxisAngle(new THREE.Vector3(0, 1, 0), q.heading);
        this.root.position.set(q.position.x + back.x, q.position.y + 0.55, q.position.z + back.z);
      }
      this.root.rotation.y = q.heading;
      this.char.update(dt);
      return;
    }
    if (this.def.soapBubbles) this.updateSoapBubbles(dt, t);

    // run over by a vehicle: fly, lie there, get up and complain
    if (this.knocked) { this.runKnocked(dt); return; }

    // cut scene: stand still and look at the middle of the scene
    if (this.scenePose && !this.talking) { this.char.faceTowards(this.scenePose, dt, 4); this.char.play('idle'); this.finish(dt); return; }

    if (this.talking) {
      if (!this.char.sitting && !this.lying) this.char.faceTowards(player.position, dt);
      this.finish(dt);
      return;
    }

    if ((this.incident || this.task) && this.char.flowToy) { this.char.setFlow(null); this.atSlot = false; }
    if (this.incident && !this.task) { this.runIncident(t, dt); this.finish(dt); return; }

    // external task (e.g. mechanic called to the quad)
    if (this.task) { this.runTask(dt); this.finish(dt); return; }

    // illegal soundbox party on the camping
    if (this.party) { this.runParty(t, dt); this.finish(dt); return; }

    const fn = BEHAVIORS[this.def.behavior] || BEHAVIORS.wander;
    fn(this, t, dt, ctx);
    if (this.def.stoned) this.root.rotation.y += Math.sin(t * 1.7 + this.root.position.x) * dt * 0.6;
    this.finish(dt);
  }

  /** Soap bubbles: drift up and with the wind, shimmer, pop. Only while the player is around. */
  updateSoapBubbles(dt, t) {
    const list = (this.soap ||= []);
    if (!SOAP.geo) {
      SOAP.geo = new THREE.SphereGeometry(1, 12, 8);
      SOAP.mats = ['#ff9ad5', '#9ae8ff', '#c8a6ff', '#fff2a0', '#a6ffcf'].map((c) => new THREE.MeshStandardMaterial({
        color: c, emissive: c, emissiveIntensity: 0.25, transparent: true, opacity: 0.32, roughness: 0.05, metalness: 0.3, depthWrite: false,
      }));
    }
    const scene = this.world.scene;
    if (this.toPlayer < 55 && list.length < 26) {
      this.soapT = (this.soapT ?? 0) - dt;
      if (this.soapT <= 0) {
        this.soapT = 0.18 + Math.random() * 0.4;
        const from = new THREE.Vector3();
        if (this.char.bubbleTip) this.char.bubbleTip.getWorldPosition(from);
        else from.copy(this.root.position).add(new THREE.Vector3(0, 1.6, 0));
        const n = 1 + (Math.random() < 0.35 ? 1 : 0);
        for (let i = 0; i < n; i++) {
          const m = new THREE.Mesh(SOAP.geo, SOAP.mats[Math.floor(Math.random() * SOAP.mats.length)]);
          const r = 0.05 + Math.random() * 0.09;
          m.scale.setScalar(r);
          m.position.copy(from);
          m.renderOrder = 5;
          scene.add(m);
          const h = this.root.rotation.y + (Math.random() - 0.5) * 1.2;
          list.push({ m, r, age: 0, life: 2.5 + Math.random() * 3.5, phase: Math.random() * 6,
            v: new THREE.Vector3(Math.sin(h) * (0.4 + Math.random() * 0.5) + 0.25, 0.25 + Math.random() * 0.35, Math.cos(h) * (0.4 + Math.random() * 0.5)) });
        }
      }
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i];
      b.age += dt;
      b.v.y += Math.sin(t * 2 + b.phase) * dt * 0.15;
      b.m.position.addScaledVector(b.v, dt);
      b.m.position.x += Math.sin(t * 1.7 + b.phase) * dt * 0.25;
      const k = b.age / b.life;
      // pop: a quick swell at the very end
      b.m.scale.setScalar(b.r * (k > 0.93 ? 1 + (k - 0.93) * 6 : 1));
      if (b.age >= b.life || this.hidden) { scene.remove(b.m); list.splice(i, 1); }
    }
  }

  finish(dt) {
    if (!this._worked && this.char.work) this.char.setWork(null);
    this._worked = false;
    if (!this.emote && !this._danced && this.char.armPose) this.char.armPose = null;
    if (this._lean && !this._danced) { this.char.model.rotation.x = this.char.model.rotation.z = 0; this._lean = false; }
    this._danced = false;
    const p = this.root.position;
    p.y = heightAt(p.x, p.z) + (this.party ? this.bob || 0 : 0) + (this.emoteY || 0);
    this.char.update(dt);
  }

  /** Drama victims: hurt, lying, drunk, high, keta, fight – plus following Franzi and being cared for. */
  runIncident(t, dt) {
    const inc = this.incident;
    const lines = STATE_LINES[inc.state || inc.mode];
    if (inc.mode === 'hurt') {
      if (!this.char.sitting) this.char.setSitting(true, true);
      this.char.play('neutral');
      if (Math.random() < dt * 0.15) this.say({ de: 'Auaaa…', en: 'Ouuch…' }, 2);
    } else if (inc.mode === 'lying') {
      if (!this.lying) { this.lying = true; this.char.play('death', 0.3, { once: true }); }
      if (Math.random() < dt * 0.12) this.say('zzz…', 2);
    } else if (inc.mode === 'drunk' || inc.mode === 'wasted') {
      if (!this.target || this.walkTo(this.target, dt, 0.8)) this.target = this.pickWanderTarget(4, this.position);
      this.root.rotation.y += Math.sin(t * 2.3) * dt * 2;
      if (Math.random() < dt * 0.1) this.say({ de: 'Hicks! …wo war ich?', en: 'Hic! …where was I?' }, 2.5);
    } else if (inc.mode === 'high') {
      if (!this.target || this.walkTo(this.target, dt, 0.6)) this.target = this.pickWanderTarget(3, this.position);
      if (Math.random() < dt * 0.1) this.say({ de: 'Hihihi… die Wolken… hihihi…', en: 'Hehehe… the clouds… hehehe…' }, 2.5);
    } else if (inc.mode === 'keta') {
      this.char.play('idle');
      this.root.rotation.y += dt * 0.25; // slowly drifting away
      if (Math.random() < dt * 0.08) this.say('……', 2);
    } else if (inc.mode === 'follow') {
      // stagger along behind Franzi, saying nonsense
      const lead = inc.leader;
      const behind = lead.position.clone().add(new THREE.Vector3(-Math.sin(lead.root.rotation.y), 0, -Math.cos(lead.root.rotation.y)).multiplyScalar(1.6));
      if (this.position.distanceTo(behind) > 0.8) this.walkTo(behind, dt, 2.4, 'walk');
      else { this.char.faceTowards(lead.position, dt); this.char.play('idle'); }
      if (inc.state === 'drunk' || inc.state === 'keta') this.root.rotation.y += Math.sin(t * 3) * dt * 0.8;
      inc.lineT -= dt;
      if (inc.lineT <= 0 && lines) { inc.lineT = 4 + Math.random() * 2; this.say(helperLine(pick(lines.follow), inc.leader), 3.6); }
    } else if (inc.mode === 'care') {
      inc.t += dt;
      if (!this.char.sitting) this.char.setSitting(true, true);
      this.char.play('neutral');
      inc.lineT -= dt;
      if (inc.lineT <= 0 && lines) { inc.lineT = 7 + Math.random() * 5; this.say(helperLine(pick(lines.care), inc.franzi), 3.5); }
      if (inc.t >= inc.until) {
        this.incident = null;
        this.char.setSitting(false);
        this.target = null;
        const who = inc.franzi?.def.name || 'Franzi';
        this.say({ de: `Danke, ${who}. Mir geht's besser. Zurück an die Arbeit!`, en: `Thanks, ${who}. I feel better. Back to work!` }, 3.5);
      }
    } else if (inc.mode === 'fight') {
      if (inc.other) this.char.faceTowards(inc.other.position, dt, 10);
      inc.cd = (inc.cd || Math.random()) - dt;
      if (inc.cd <= 0) {
        inc.cd = 0.8 + Math.random() * 0.8;
        this.char.play(inc.argue ? (Math.random() < 0.5 ? 'wave' : 'interact') : Math.random() < 0.5 ? 'punchL' : 'punchR', 0.1, { once: true });
        if (Math.random() < 0.3) this.say(pick(inc.shouts || [{ de: 'MEIN Löffel!', en: 'MY spoon!' }]), 2);
      }
    }
  }

  runParty(t, dt) {
    const pt = this.party;
    if (this.char.sitting) this.standUp();
    if (this.position.distanceTo(pt.pos) > 0.8) { this.walkTo(pt.pos, dt, 2.2); return; }
    // dancing around the box, everyone with their own moves
    this.char.faceTowards(pt.box, dt, 1.2);
    this.bob = this.dance((pt.dance ||= { ph: pt.pos.x }), t, dt);
    pt.lineT -= dt;
    if (pt.lineT <= 0 && this.manager?.partyLine) { pt.lineT = 5 + Math.random() * 6; this.say(this.manager.partyLine(), 2.5); }
  }

  /** Pivot group around the hips so the whole body can somersault (identity unless knocked). */
  tumbleRig() {
    const c = this.char;
    if (!c.tumble) {
      const h = 0.9 * ((c.look.height || 1.8) / 1.8);
      const pivot = new THREE.Group();
      const inner = new THREE.Group();
      pivot.position.y = h;
      inner.position.y = -h;
      pivot.userData.h = h;
      c.root.remove(c.model);
      inner.add(c.model);
      pivot.add(inner);
      c.root.add(pivot);
      c.tumble = pivot;
    }
    return c.tumble;
  }

  /**
   * Thrown off the trailer bench: wobble with flailing arms and tip over the side wall (`side` = ±1, towards
   * the own left/right), then `launch()` – which lets go of the seat and calls knock().
   */
  tipOut(side, launch, shout) {
    this.tipping = { t: 0, side, launch };
    if (shout) this.say(shout, 1.5);
  }

  runTipping(dt) {
    const tp = this.tipping, c = this.char;
    tp.t += dt;
    const f = Math.min(1, tp.t / 0.6);
    this.root.rotation.y = this.riding.heading;
    this.root.position.y += f * f * 0.3; // rising off the bench
    const tb = this.tumbleRig();
    tb.rotation.set(0, 0, -tp.side * f * f * 0.85 + Math.sin(tp.t * 28) * 0.07 * (1 - f));
    c.update(dt);
    // windmilling arms
    const w = Math.sin(tp.t * 24) * 0.45;
    c.armPose = { L: [0.55, 1.75 + w, 0.1], R: [-0.55, 1.75 - w, 0.1] };
    c.applyArmPose();
    if (f >= 1) {
      this.tipping = null;
      c.armPose = null;
      tb.rotation.set(0, 0, 0);
      tp.launch();
    }
  }

  stopTipping() {
    if (!this.tipping) return;
    this.tipping = null;
    this.char.armPose = null;
    this.char.tumble?.rotation.set(0, 0, 0);
  }

  /**
   * Hit by the quad / wheel loader: flies backwards head over heels, bounces, slides, lies there.
   * reaction: { shout, line, karma, oblivious, angry } – plus for falls from a height (trailer):
   * y0 (start height), minVy (launch at least this hard), flips (somersaults), rx0 (already leaning back this far).
   */
  knock(dir, speed, reaction) {
    if (this.knocked || this.hidden) return false;
    this.char.setWork(null);
    this.char.armPose = null;
    if (this.char.sitting) this.char.setSitting(false);
    this.char.setFlow?.(null);
    const tb = this.tumbleRig();
    const h = tb.userData.h;
    // turn towards the vehicle, so they fly backwards and flip over backwards
    this.root.rotation.y = Math.atan2(-dir.x, -dir.z);
    const vy = Math.max(reaction.minVy || 0, 3.2 + speed * 0.5), y0 = reaction.y0 ?? 0.15;
    const lieY = -h + 0.14; // lying on the back: hips just above the ground
    const air = (vy + Math.sqrt(vy * vy + 40 * (y0 - lieY))) / 20; // time until the back hits the ground (g = 20)
    const flips = reaction.flips ?? (speed > 7 ? 1 : 0);
    this.knocked = {
      vx: dir.x * speed * 0.9, vz: dir.z * speed * 0.9, vy, y: y0, t: 0, phase: 'fly', air, lieY,
      rx: -(Math.PI / 2 + flips * Math.PI * 2), rz: (Math.random() - 0.5) * 1.4, spin: (Math.random() - 0.5) * 3, bounced: false, reaction,
      rx0: reaction.rx0 || 0,
    };
    tb.rotation.set(this.knocked.rx0, 0, 0);
    if (reaction.shout) this.say(reaction.shout, 1.5);
    this.char.play('hit', 0.05, { once: true, timeScale: 1.4 });
    const p = this.root.position;
    this.world.spawnDust?.(p, 0.25, { n: 14, size: 0.22, y: p.y + 0.4, life: 0.9 });
    return true;
  }

  runKnocked(dt) {
    const k = this.knocked;
    const p = this.root.position;
    const tb = this.char.tumble;
    k.t += dt;
    const puff = (n) => this.world.spawnDust?.(p, 0.35, { n, size: 0.2, y: heightAt(p.x, p.z) + 0.15, life: 1 });
    if (k.phase === 'fly' || k.phase === 'bounce') {
      p.x += k.vx * dt; p.z += k.vz * dt;
      k.vy -= 20 * dt;
      k.y += k.vy * dt;
      if (k.phase === 'fly') {
        const f = Math.min(1, k.t / k.air);
        tb.rotation.x = k.rx0 + (k.rx - k.rx0) * f;
        tb.rotation.z = k.rz * Math.sin(f * Math.PI);
        this.root.rotation.y += k.spin * dt;
      }
      this.world.colliders.resolve(p, 0.4);
      if (k.y <= k.lieY && k.vy < 0) {
        k.y = k.lieY;
        tb.rotation.set(-Math.PI / 2, 0, 0);
        if (!k.bounced && k.vy < -5) {
          // first impact: bounce once
          k.bounced = true;
          k.vy = -k.vy * 0.25;
          k.vx *= 0.55; k.vz *= 0.55;
          k.phase = 'bounce';
          puff(16);
        } else {
          k.phase = 'down'; k.t = 0;
          puff(10);
          this.char.play('neutral', 0.3);
        }
      }
    } else if (k.phase === 'down') {
      // slide to a halt, then lie there for a moment
      const fr = Math.exp(-6 * dt);
      k.vx *= fr; k.vz *= fr;
      p.x += k.vx * dt; p.z += k.vz * dt;
      this.world.colliders.resolve(p, 0.4);
      // dazed twitch
      tb.rotation.z = Math.sin(k.t * 9) * 0.04 * Math.max(0, 1 - k.t);
      if (k.t > (k.reaction.oblivious ? 2.8 : 1.8)) { k.phase = 'up'; k.t = 0; this.char.play('idle', 0.6); }
    } else if (k.phase === 'up') {
      // sit up and get back on the feet
      const f = Math.min(1, k.t / 0.9);
      const e = f * f * (3 - 2 * f);
      tb.rotation.set(-Math.PI / 2 * (1 - e), 0, 0);
      k.y = k.lieY * (1 - e);
      if (f >= 1) {
        tb.rotation.set(0, 0, 0);
        this.knocked = null;
        this.target = null;
        p.y = heightAt(p.x, p.z);
        this.say(k.reaction.line, 4.5);
        if (k.reaction.angry) { this.angryT = 3; this.char.play('punchR', 0.1, { once: true }); }
        this.manager?.onGotUp?.(this, k.reaction);
        this.char.update(dt);
        return;
      }
    }
    this.char.update(dt);
    p.y = heightAt(p.x, p.z) + k.y;
  }

  runTask(dt) {
    const tk = this.task;
    if (this.char.sitting && !this.ridingBike) this.standUp();
    if (tk.phase === 'go') {
      const goal = tk.detour && tk.detourT > 0 ? tk.detour : tk.pos();
      if (tk.detourT > 0) tk.detourT -= dt;
      const r = this.walkTo(goal, dt, tk.speed || 4.5, tk.anim || 'run');
      if (r === 'stuck') {
        tk.stucks = (tk.stucks || 0) + 1;
        const tp = tk.pos();
        const far = this.toPlayer > 35 && tp.distanceTo(this.manager?.playerPos || tp) > 35;
        if (far || tk.stucks > 4) {
          // nobody's watching: take the "shortcut"
          this.root.position.set(tp.x + 2, 0, tp.z + 1.5);
          this.world.colliders.resolve(this.root.position, 0.4);
        } else {
          // sidestep around the obstacle for a moment
          const dx = tp.x - this.position.x, dz = tp.z - this.position.z;
          const side = tk.stucks % 2 ? 1 : -1;
          tk.detour = new THREE.Vector3(this.position.x - dz * 0.4 * side, 0, this.position.z + dx * 0.4 * side);
          tk.detourT = 1.5;
        }
      }
      const d = this.root.position.distanceTo(tk.pos());
      if (r === true || d < (tk.arriveDist || 2.2)) { tk.phase = 'work'; tk.t = tk.workTime || 4; this.say(tk.arriveLine || '…', 3); }
    } else if (tk.phase === 'work' && tk.roam) {
      // helping out on the spot: stroll between a few points around it, bend down, pick something up, repeat
      if (tk.lines && (tk.lineT = (tk.lineT ?? 6) - dt) <= 0) { tk.lineT = 11 + Math.random() * 8; if (!this.bubble) this.say(pick(tk.lines), 3.5); }
      if (tk.spot) {
        if (this.walkTo(tk.spot, dt, 1.6) !== false || this.position.distanceTo(tk.spot) < 0.6) { tk.spot = null; tk.t = 1.6 + Math.random() * 1.8; }
      } else if ((tk.t -= dt) > 0) {
        this.char.play('interact');
      } else {
        const c = tk.pos(), a = Math.random() * Math.PI * 2, r = Math.random() * tk.roam;
        tk.spot = new THREE.Vector3(c.x + Math.cos(a) * r, 0, c.z + Math.sin(a) * r);
      }
    } else if (tk.phase === 'work') {
      this.char.faceTowards(tk.pos(), dt);
      this.char.play('interact');
      tk.t -= dt;
      if (tk.t <= 0) { const done = tk.then; this.task = null; done?.(); }
    }
  }

  /** May this person stop and stand with the player? (only two at a time) */
  canAttend() {
    const m = this.manager;
    if (!m) return true;
    m.attending ||= new Set();
    if (m.attending.has(this)) return true;
    if (m.attending.size >= 2) return false;
    m.attending.add(this);
    return true;
  }

  /** Walk over, wave like mad, maybe hop, say something, walk off again. */
  runVisit(dt, player) {
    const v = this.visit;
    v.t += dt;
    if (v.t > 25 || this.toPlayer > 45) { this.visit = null; return false; }
    if (!v.at) {
      const d = this.position.clone().sub(player.position).setY(0);
      if (d.lengthSq() < 0.01) d.set(1, 0, 0);
      const goal = player.position.clone().add(d.normalize().multiplyScalar(2.8));
      if (this.walkTo(goal, dt, this.speed * 1.4) && this.toPlayer < 5) { v.at = true; v.wave = 2.6; this.startEmote('bigwave', 2.6); if (!this.bubble) this.say(this.line(), 3); }
      else if (this.toPlayer < 3.2) { v.at = true; v.wave = 2.6; this.startEmote('bigwave', 2.6); }
      return true;
    }
    this.char.faceTowards(player.position, dt);
    if ((v.wave -= dt) > 0) { this.runEmote(dt); return true; }
    this.visit = null; this.emote = null; this.emoteY = 0;
    this.target = this.pickWanderTarget(); // and back to whatever they were doing
    return false;
  }

  /** Working on something: a tool in the hands (crew → hammer/saw/drill…, anyone → also shovel, tape measure). */
  doWork(kind) {
    this._worked = true;
    if (kind) this.char.setWork(kind);
    else if (!this.char.work) {
      const builder = ['builder', 'worker', 'mechanic'].includes(this.def.behavior);
      this.char.setWork(pick(builder ? ['hammer', 'hammer', 'saw', 'drill', 'measure', 'shovel'] : ['hammer', 'shovel', 'saw', 'drill', 'measure']));
    }
    this.char.play('idle', 0.25);
  }

  /**
   * One frame of dancing; `d` keeps the dancer's state ({ ph }), `t` runs on. Every few seconds a new move from
   * DANCE_MOVES: arms via IK, hips/turns via the root, a little body lean, stepping on the spot. Returns the bounce height.
   */
  dance(d, t, dt) {
    const c = this.char;
    if (!d.move || t > d.until || t < d.until - 8) {
      d.move = pick(DANCE_MOVES.filter((m) => m !== d.move));
      d.until = t + 3 + Math.random() * 3.5;
    }
    const bt = t * 7.2 + d.ph;                    // one bounce per beat
    const b = Math.abs(Math.sin(bt)), s = Math.sin(bt), sw = Math.sin(bt * 0.5);
    let y = b * 0.07, L = null, R = null, lx = 0, lz = 0, off = 0, clip = 'idle', ts = 1.8;
    switch (d.move) {
      case 'bounce': // bounce, sway, throw an arm up now and then
        y = b * 0.09;
        this.root.rotation.y += Math.sin(t * 1.9 + d.ph) * dt * 1.6;
        if (Math.sin(t * 0.9 + d.ph) > 0.3) clip = 'wave';
        break;
      case 'pump': { // one fist in the air, changing sides every few beats
        const r = Math.sin(bt * 0.125) > 0, up = [0.3, 1.72 + b * 0.38, 0.2], low = [0.3, 1.02, 0.18];
        y = b * 0.1;
        L = r ? low : up; R = r ? [-up[0], up[1], up[2]] : [-low[0], low[1], low[2]];
        this.root.rotation.y += Math.sin(t * 1.3 + d.ph) * dt * 0.9;
        break;
      }
      case 'handsup': // both arms up, swaying from side to side
        L = [0.3 + sw * 0.32, 2.02, 0.1]; R = [-0.3 + sw * 0.32, 2.02, 0.1];
        lz = -sw * 0.09;
        break;
      case 'twist': // hips left-right, arms pumping against each other
        y = b * 0.05; clip = 'walk'; ts = 1.5;
        this.root.rotation.y += Math.cos(bt) * dt * 4.5;
        L = [0.36, 1.15, 0.12 + 0.3 * s]; R = [-0.36, 1.15, 0.12 - 0.3 * s];
        break;
      case 'flow': { // dreamy: hands drawing circles, slowly turning
        const a = t * 2.3 + d.ph;
        y = b * 0.03; ts = 1;
        L = [0.45 + 0.28 * Math.cos(a), 1.5 + 0.38 * Math.sin(a), 0.25];
        R = [-0.45 + 0.28 * Math.cos(a), 1.5 - 0.38 * Math.sin(a), 0.25];
        lz = Math.sin(a * 0.5) * 0.08;
        this.root.rotation.y += dt * 0.9;
        break;
      }
      case 'headbang': // fists low, head nodding along
        y = b * 0.04; lx = b * 0.1;
        L = [0.24, 1.02 + b * 0.14, 0.3]; R = [-0.24, 1.02 + b * 0.14, 0.3];
        if (!(c.nodT > 0)) c.nod();
        break;
      case 'jump': // jumping high, arms punching up in turns
        y = b * 0.3;
        L = [0.3, 1.65 + 0.42 * Math.max(0, s), 0.15]; R = [-0.3, 1.65 + 0.42 * Math.max(0, -s), 0.15];
        break;
      case 'sidestep': // step left, step right, clapping
        y = b * 0.05; clip = 'walk'; ts = 1.2;
        off = sw * 0.3; lz = Math.cos(bt * 0.5) * 0.06;
        L = [0.04 + 0.26 * b, 1.3, 0.36]; R = [-0.04 - 0.26 * b, 1.3, 0.36];
        break;
      case 'robot': { // stiff poses, snapping on the beat
        const q = Math.floor(bt / Math.PI) & 3, P = DANCE_ROBOT[q];
        y = 0; ts = 0.2;
        L = P[0]; R = P[1];
        this.root.rotation.y += (q & 1 ? 1 : -1) * dt * 0.7;
        break;
      }
    }
    // step sideways without drifting away
    if (off || d.off) {
      const h = this.root.rotation.y, dx = off - (d.off || 0);
      this.root.position.x += Math.cos(h) * dx; this.root.position.z -= Math.sin(h) * dx;
      d.off = off;
    }
    // arms glide from one move into the next
    if (L) {
      const k = d.move === 'robot' ? 1 : Math.min(1, dt * 12);
      d.L ||= [...L]; d.R ||= [...R];
      for (let i = 0; i < 3; i++) { d.L[i] += (L[i] - d.L[i]) * k; d.R[i] += (R[i] - d.R[i]) * k; }
      c.armPose = { L: d.L, R: d.R };
    } else { c.armPose = null; d.L = d.R = null; }
    c.model.rotation.x = lx; c.model.rotation.z = lz;
    this._lean = true; this._danced = true;
    c.play(clip, 0.25, { timeScale: ts });
    return y;
  }

  /** Little moments: dancing near music, a big wave, hops, a somersault, a spin, cheering, stretching… */
  startEmote(kind, dur) {
    this.emote = { kind, t: 0, dur, ph: Math.random() * 6 };
    if (kind === 'roll') this.char.play('roll', 0.15, { once: true });
  }

  runEmote(dt) {
    const e = this.emote;
    if (!e) return false;
    e.t += dt;
    const t = e.t;
    if (t >= e.dur) { this.emote = null; this.emoteY = 0; this.char.play('idle', 0.3); return false; }
    if (e.kind === 'dance') {
      this.emoteY = this.dance(e, t + e.ph, dt);
    } else if (e.kind === 'bigwave') {
      this.emoteY = Math.max(0, Math.sin(t * 7)) * 0.12; // waving with little jumps
      this.char.play('wave', 0.2, { timeScale: 1.6 });
    } else if (e.kind === 'hop') {
      const k = (t % 0.55) / 0.55;
      this.emoteY = Math.sin(Math.PI * k) * 0.35;
      this.char.play('idle', 0.2);
    } else if (e.kind === 'spin') {
      // a happy pirouette with the arms out
      const k = Math.min(1, t / e.dur);
      this.root.rotation.y += dt * (Math.PI * 2 / e.dur) * (1 + Math.sin(k * Math.PI));
      this.emoteY = Math.sin(k * Math.PI) * 0.08;
      this.char.armPose = { L: [0.75, 1.42, 0.05], R: [-0.75, 1.42, 0.05] };
      this.char.play('idle', 0.2);
    } else if (e.kind === 'cheer') {
      // both arms up, jumping for joy
      this.emoteY = Math.abs(Math.sin(t * 6.5)) * 0.28;
      const w = Math.sin(t * 13) * 0.08;
      this.char.armPose = { L: [0.32 + w, 2.05, 0.1], R: [-0.32 - w, 2.05, 0.1] };
      this.char.play('idle', 0.2);
    } else if (e.kind === 'stretch') {
      // a long stretch: arms up high, then out to the sides
      const k = Math.min(1, t / e.dur), up = Math.sin(k * Math.PI);
      this.char.armPose = k < 0.6 ? { L: [0.15, 1.6 + up * 0.55, 0.05], R: [-0.15, 1.6 + up * 0.55, 0.05] } : { L: [0.7, 1.45, -0.05], R: [-0.7, 1.45, -0.05] };
      this.char.play('idle', 0.4);
    } else if (e.kind === 'jacks') {
      // jumping jacks
      const ph = (t * 2.6) % 1, open = ph < 0.5;
      this.emoteY = Math.sin(ph * Math.PI * 2) > 0 ? Math.sin(ph * Math.PI * 2) * 0.18 : 0;
      this.char.armPose = open ? { L: [0.55, 1.95, 0.05], R: [-0.55, 1.95, 0.05] } : { L: [0.3, 0.9, 0.05], R: [-0.3, 0.9, 0.05] };
      this.char.play('idle', 0.15);
    } else if (e.kind === 'roll') {
      // somersault: the roll clip, moving forward a bit
      const h = this.root.rotation.y, s = t < 1 ? 1.8 : 0;
      this.root.position.x += Math.sin(h) * s * dt;
      this.root.position.z += Math.cos(h) * s * dt;
      this.world.colliders?.resolve?.(this.root.position, 0.4);
    }
    return true;
  }

  /** Is live music playing close by? (the mainstage, the Forest Dome once it stands) */
  nearMusic(game) {
    const p = this.position, st = game?.world?.structures;
    const near = (o, r) => o && Math.hypot(o.position.x - p.x, o.position.z - p.z) < r;
    return near(st?.mainstage?.object, 30) || near(st?.forest_dome?.object, 24);
  }

  /** After arriving somewhere: maybe do something fun instead of just standing. */
  maybeEmote(game) {
    if (this.toPlayer > 60 || this.char.sitting) return;
    const r = Math.random();
    if (this.nearMusic(game) && r < 0.4) this.startEmote('dance', 4 + Math.random() * 5);
    else if (this.toPlayer < 18 && r < 0.05) this.startEmote('bigwave', 2.2);
    else if (r < 0.12) this.startEmote('hop', 1.1 + Math.random() * 0.6);
    else if (r < 0.15) this.startEmote('roll', 1.4);
    else if (r < 0.185) this.startEmote('spin', 1.3);
    else if (r < 0.215) this.startEmote('cheer', 1.6 + Math.random());
    else if (r < 0.255) this.startEmote('stretch', 2.4);
    else if (r < 0.28) this.startEmote('jacks', 2 + Math.random() * 1.5);
  }

  /**
   * Someone walks up (within 5 m): each encounter gets its own reaction – a wave, a nod, a quick "hey!",
   * a big happy wave, or nothing at all because they're busy, on their way somewhere or just in their own
   * world. `friendly` (per person) tilts the odds. ctx: { busy, going } from the behaviour.
   * Returns true while the reaction holds the NPC in place.
   */
  greetCheck(dt, player, ctx = {}) {
    if (this.toPlayer < 5 && !this.greeted) {
      this.greeted = true;
      this.greetReact(ctx);
    }
    if (this.toPlayer > 14) { this.greeted = false; this.snub = false; }
    if (this.waveT > 0) {
      this.waveT -= dt;
      this.char.faceTowards(player.position, dt);
      if (this.waveIdle) this.char.play('idle', 0.2);
      return true;
    }
    return false;
  }

  greetReact({ busy = false, going = false } = {}) {
    const f = this.friendly ??= 0.35 + Math.random() * 0.65;
    const r = Math.random();
    const talkFree = !this.bubble;
    const stop = (secs, anim) => {
      if (!this.canAttend()) return false;
      this.waveT = secs;
      this.waveIdle = anim !== 'wave';
      if (anim === 'wave') this.char.play('wave', 0.2, { once: true });
      else this.char.nod?.();
      return true;
    };
    this.snub = false;
    if (busy) {
      // hands full: mostly they keep working, sometimes a quick word or a short nod
      if (r < 0.45) { this.snub = true; return; }
      if (r < 0.75 && talkFree) { this.say(pick(GREET_BUSY), 2.2); this.snub = true; return; }
      if (!stop(0.9, 'nod')) this.snub = true;
      return;
    }
    if (going) {
      // on the way somewhere: a "hey!" in passing, a nod – or they just walk on
      if (r < 0.35 * (1.3 - f)) { this.snub = true; return; }
      if (r < 0.7 && talkFree) { this.say(pick(Math.random() < 0.5 ? GREET_PASSING : GREET_HI), 2); this.snub = true; return; }
      if (r < 0.85) { this.snub = true; this.char.nod?.(); return; } // nod while walking on
      if (!stop(1.6, 'wave')) this.snub = true;
      return;
    }
    // standing around: the full range
    const ignore = 0.25 * (1.3 - f);
    if (r < ignore) { this.snub = true; return; }
    if (r < ignore + 0.3 * f) { if (!stop(1.8, 'wave')) this.snub = true; else if (talkFree && Math.random() < 0.4) this.say(pick(GREET_HI), 2); return; }
    if (r < ignore + 0.3 * f + 0.2) { if (!stop(1.0, 'nod')) this.snub = true; return; }
    if (r < 0.93 && talkFree) { this.say(pick(GREET_HI), 2.2); stop(1.2, 'nod'); return; }
    if (this.toPlayer > 2.5) { this.startEmote('bigwave', 2); this.snub = true; return; } // very happy to see you
    if (!stop(1.8, 'wave')) this.snub = true;
  }

  inTalkRange(player) {
    return this.root.position.distanceTo(player.position) < TALK_RANGE;
  }

  // ----------------------------------------------------------------- Leo
  relocate(playerPos) {
    const names = Object.keys(this.world.spots).filter((n) => !n.startsWith('chill'));
    for (let i = 0; i < 20; i++) {
      const s = this.world.spots[pick(names)];
      if (!playerPos || s.distanceTo(playerPos) > 80) {
        this.root.position.set(s.x + (Math.random() - 0.5) * 4, 0, s.z + (Math.random() - 0.5) * 4);
        this.world.colliders.resolve(this.root.position, 0.4);
        this.home = this.root.position.clone();
        break;
      }
    }
    this.state = 'lurk';
    this.stateT = 25 + Math.random() * 30;
    this.root.visible = true;
  }
}

// =================================================================== behaviours
const BEHAVIORS = {
  stationary(n, t, dt, { player }) {
    if (n.greetCheck(dt, player)) return;
    if (n.toPlayer < 8 && !n.snub) n.char.faceTowards(player.position, dt, 4);
    n.char.play('idle');
  },

  wander(n, t, dt, { player, game }) {
    if (n.visit && n.runVisit(dt, player)) return;
    if (n.scaleHelp > 0) { // sawing dragon scales with Jimmy's crew for a while (Scales.sendHelper)
      n.scaleHelp -= dt;
      const log = n.world.spots.scale_table;
      if (log) n.char.faceTowards(log, dt, 4);
      n.doWork('saw');
      if (n.scaleHelp <= 0) n.target = null;
      return;
    }
    if (n.emote) { if (n.toPlayer < 2.2) { n.emote = null; n.emoteY = 0; } else if (n.runEmote(dt)) return; }
    if (n.greetCheck(dt, player, { busy: n.wait > 0 && n.workAnim, going: !!n.target && !(n.wait > 0) })) return;
    if (n.toPlayer < 3.5 && !n.snub && n.canAttend()) { n.char.faceTowards(player.position, dt); n.char.play('idle'); return; }
    if (n.wait > 0) { n.wait -= dt; if (n.workAnim) n.doWork(); else n.char.play('idle'); return; }
    // don't settle right next to the player unless you're one of the two who stopped
    if (n.target && n.toPlayer < 6 && Math.hypot(n.target.x - player.position.x, n.target.z - player.position.z) < 3.5) n.target = null;
    if (!n.target) n.target = n.pickWanderTarget();
    const fr = n.def.frantic; // Robin looking for his wagon: runs, barely stops, changes his mind all the time
    const r = fr ? n.walkTo(n.target, dt, 5, 'run') : n.walkTo(n.target, dt);
    if (r) {
      n.target = null; n.workAnim = !fr && Math.random() < 0.5; n.wait = fr ? 0.3 + Math.random() * 1.2 : 2 + Math.random() * 5;
      if (!fr) n.maybeEmote(game);
      // roamers move on to another part of the camp / festival now and then
      if (n.def.roam && Math.random() < (fr ? 0.6 : 0.3)) { const h = n.resolveSpot(n.def.roam); if (h) n.home = h; }
    }
  },

  patrol(n, t, dt, ctx) { BEHAVIORS.route(n, dt, ctx, false); },
  runner(n, t, dt, ctx) { BEHAVIORS.route(n, dt, ctx, true); },
  worker(n, t, dt, ctx) { BEHAVIORS.route(n, dt, ctx, false, true); },

  route(n, dt, { player }, running, working) {
    if (!running && n.greetCheck(dt, player, { busy: working && n.wait > 0, going: !!n.target && !(n.wait > 0) })) return;
    if (!running && n.toPlayer < 3.5 && !n.snub && n.canAttend()) { n.char.faceTowards(player.position, dt); n.char.play('idle'); return; }
    if (n.wait > 0) {
      n.wait -= dt;
      if (n.sawing) { n.char.faceTowards(n.sawing, dt, 4); n.doWork('saw'); } else if (working) n.doWork(); else n.char.play('idle');
      return;
    }
    n.sawing = null;
    if (!n.target) {
      n.routeIdx = (n.routeIdx + 1) % n.def.route.length;
      n.target = n.resolveSpot(n.def.route[n.routeIdx]);
      // exact work spots (scale_w…: the dragon scale gazebo) are taken as they are, the rest is "somewhere around there"
      const exact = n.def.route[n.routeIdx].startsWith('scale_w');
      if (n.target && !exact) { n.target.x += (Math.random() - 0.5) * 6; n.target.z += (Math.random() - 0.5) * 6; }
    }
    if (!n.target) return;
    const r = n.walkTo(n.target, dt, running ? 7.5 : (working ? 2.4 : n.speed), running ? 'run' : 'walk');
    if (r) {
      n.target = null; n.wait = running ? 0.4 : (working ? 5 + Math.random() * 5 : 2 + Math.random() * 3);
      // at the gazebo: saw scales for a good while
      if (r === true && n.def.route[n.routeIdx].startsWith('scale_w')) { n.wait = 30 + Math.random() * 25; n.sawing = n.resolveSpot('scale_table'); }
    }
  },

  // Jimmy & Lara: saw scales in the gazebo left of the dragon, carry them over and nail them onto its arms
  scaler(n, t, dt, { player }) {
    if (n.greetCheck(dt, player, { busy: n.wait > 0 })) return;
    if (n.toPlayer < 2.4 && !n.snub && n.canAttend()) { n.char.faceTowards(player.position, dt); n.char.play('idle'); return; }
    if (n.wait > 0) {
      n.wait -= dt;
      if (n.lookAt) n.char.faceTowards(n.lookAt, dt, 4);
      n.doWork(n.nailing ? 'hammer' : 'saw');
      return;
    }
    if (!n.target) {
      const d = n.def;
      n.nailing = !n.nailing && Math.random() < (d.nail ?? 0.4);
      const arm = Math.random() < 0.5 ? '' : '2';
      n.target = n.resolveSpot(n.nailing ? `scale_dragon${arm}` : d.saw) || n.home.clone();
      if (n.nailing) { n.target.x += (Math.random() - 0.5) * 1.6; n.target.z += Math.random() * 1.2; }
      n.lookAt = n.resolveSpot(n.nailing ? `scale_arm${arm}` : 'scale_log');
    }
    const r = n.walkTo(n.target, dt, 1.7);
    if (r) { n.target = null; n.wait = n.nailing ? 8 + Math.random() * 8 : 14 + Math.random() * 14; }
  },

  // Leo: never where you are. Flees when you get close, then teleports somewhere else.
  elusive(n, t, dt, { player, game }) {
    // caught him! (speed, cornering him, pure luck)
    if (n.toPlayer < 1.7 && n.state !== 'away' && n.root.visible && game?.registered && !game.ui.dialogOpen) { game.catchLeo(n); return; } // 'away' = invisible until he pops up elsewhere
    if (n.state === 'lurk') {
      n.stateT -= dt;
      if (n.wait > 0) { n.wait -= dt; n.char.play('idle'); } else {
        if (!n.target) n.target = n.pickWanderTarget(6);
        if (n.walkTo(n.target, dt, 2)) { n.target = null; n.wait = 2 + Math.random() * 4; }
      }
      if (n.toPlayer < 24) {
        n.state = 'flee';
        n.stateT = 7;
        n.say(n.line(), 3);
        const away = new THREE.Vector3().subVectors(n.position, player.position).setY(0).normalize();
        n.fleeTarget = n.position.clone().addScaledVector(away, 60);
        game?.onLeoSeen(n);
      } else if (n.stateT <= 0) n.relocate(player.position);
    } else if (n.state === 'flee') {
      n.stateT -= dt;
      const r = n.walkTo(n.fleeTarget, dt, 9.5, 'run');
      if (r === 'stuck') n.fleeTarget = n.pickWanderTarget(30, n.position);
      if (n.stateT <= 0 || n.toPlayer > 50) {
        // gone for a while before he pops up somewhere else
        n.state = 'away';
        n.stateT = 15 + Math.random() * 20;
        n.root.visible = false;
      }
    } else if (n.state === 'away') {
      n.stateT -= dt;
      if (n.stateT <= 0) n.relocate(player.position);
    }
  },

  // Thompsen: sits on the beer bench and laughs.
  sitter(n, t, dt) {
    // got up (party, drama, run over…)? walk back to the seat first
    if (!n.char.sitting) {
      if (n.position.distanceTo(n.home) > 0.7) { n.walkTo(n.home, dt, 1.5); return; }
      n.sitAt(n.home, n.resolveSpot(n.def.face || 'chill') || n.home);
    }
    n.char.play('neutral');
    if (Math.random() < dt * 0.05 && !n.bubble) n.say(n.line(), 2.5);
  },

  // Thomas (id thompsen): beer bench by day; once it gets dark he sits in front of his red wagon and listens to music.
  thompsen(n, t, dt) {
    const sp = n.world.spots;
    n.dayHome ||= n.home.clone();
    const evening = n.world.night > 0.45 && !!sp.tinyhaus_seat;
    const seat = evening ? sp.tinyhaus_seat : n.dayHome;
    if (n.home.distanceTo(seat) > 0.1) { // time to move
      n.home = seat.clone();
      if (n.char.sitting) n.standUp();
      if (!(n.toPlayer < 40)) n.root.position.copy(seat); // nobody watches: he is simply there
    }
    n.atWagon = false;
    if (!n.char.sitting) {
      if (n.position.distanceTo(n.home) > 0.7) { n.walkTo(n.home, dt, 1.5); return; }
      n.sitAt(n.home, (evening ? sp.tinyhaus_face : sp.chill) || n.home);
    }
    n.atWagon = evening;
    n.char.play('neutral');
    if (evening) n.root.rotation.y += Math.sin(t * 2.2) * dt * 0.25; // sways to the radio
    if (Math.random() < dt * 0.05 && !n.bubble) n.say(n.line(), 2.5);
  },

  // Zdenko: drunk, clueless, kung fu, sits with Thompsen, pesters AFK players.
  estenko(n, t, dt, { player, game }) {
    n.stateT -= dt;
    const seat = n.world.spots.chill_seat1;
    const table = n.world.spots.chill;
    // AFK pestering has priority
    if (game && game.afkTime > 18 && !n.incident && !['pester', 'pesterTalk', 'pesterWait', 'pesterLeave'].includes(n.state)) {
      n.standUp();
      if (n.toPlayer > 45) {
        // sneak up out of sight: appear ~30 m behind the camera, then come running
        const cam = game.cam;
        const bx = Math.sin(cam.yaw) * 30, bz = Math.cos(cam.yaw) * 30;
        n.root.position.set(player.position.x + bx, 0, player.position.z + bz);
        n.world.colliders.resolve(n.root.position, 0.4);
      }
      n.state = 'pester';
      n.stateT = 40;
    }
    switch (n.state) {
      case 'pester': {
        const r = n.walkTo(player.position, dt, 5, 'run');
        if (r === 'stuck') {
          // Zdenko doesn't do obstacles. He just… appears.
          const a = Math.random() * Math.PI * 2;
          n.root.position.set(player.position.x + Math.cos(a) * 2.5, 0, player.position.z + Math.sin(a) * 2.5);
          n.world.colliders.resolve(n.root.position, 0.4);
        }
        if (n.toPlayer < 2.2 || r === true) {
          n.state = 'pesterTalk';
          n.stateT = 3.5;
          n.say(pick(n.def.afkLines), 3.5);
          game?.audio?.blip();
        } else if (n.stateT <= 0) n.state = 'idle';
        break;
      }
      case 'pesterTalk':
        n.char.faceTowards(player.position, dt);
        n.char.play(n.stateT > 2 ? 'wave' : 'idle');
        if (n.stateT <= 0) {
          n.state = game && game.afkTime > 18 ? 'pesterWait' : 'pesterLeave';
          n.stateT = game && game.afkTime > 18 ? 6 + Math.random() * 4 : 0;
        }
        break;
      case 'pesterWait': // still AFK? pester again
        n.char.faceTowards(player.position, dt);
        if (Math.random() < dt * 0.4) n.char.play(pick(['punchL', 'kickR']), 0.1, { once: true });
        if (game.afkTime < 1) n.state = 'pesterLeave';
        else if (n.stateT <= 0) { n.state = 'pesterTalk'; n.stateT = 3.5; n.say(pick(n.def.afkLines), 3.5); }
        break;
      case 'pesterLeave':
        n.state = 'wander'; n.stateT = 15; n.target = null;
        break;
      case 'sit':
        if (!n.char.sitting) n.sitAt(seat, table);
        n.char.play('neutral');
        if (n.stateT <= 0) { n.standUp(); n.state = 'wander'; n.stateT = 20 + Math.random() * 20; }
        break;
      case 'goSit': {
        const r = n.walkTo(seat, dt, 1.4);
        if (r) { n.sitAt(seat, table); n.stateT = 25 + Math.random() * 30; }
        if (n.stateT <= 0) n.state = 'wander';
        break;
      }
      case 'goWerkstatt': {
        const r = n.walkTo(n.world.spots.werkstatt_seat, dt, 1.4);
        if (r === true) { n.state = 'werkstatt'; n.stateT = 35 + Math.random() * 30; }
        else if (n.stateT <= 0) { n.state = 'wander'; n.stateT = 20; }
        break;
      }
      case 'goHut': { // his own garden shed in the crew camp: chair under the porch
        const hs = n.world.spots.zdenko_seat;
        const r = n.walkTo(hs, dt, 1.4);
        if (r) { n.sitAt(hs, n.world.spots.zdenko_table); n.state = 'hut'; n.stateT = 40 + Math.random() * 40; }
        else if (n.stateT <= 0) { n.state = 'wander'; n.stateT = 20; }
        break;
      }
      case 'hut':
        n.char.play('neutral');
        if (Math.random() < dt * 0.04 && !n.bubble) n.say(pick([{ de: 'Meine Hütte. Mein Stuhl. Mein Bier. Respekt.', en: 'My hut. My chair. My beer. Respect.' }, { de: 'Hier chillt der Chef.', en: 'This is where the boss chills.' }, { de: '*prostet der Hütte zu*', en: '*raises his bottle to the hut*' }]), 3);
        if (n.stateT <= 0) { n.standUp(); n.state = 'wander'; n.stateT = 20 + Math.random() * 20; }
        break;
      case 'werkstatt': // radio on, head nodding
        n.char.faceTowards(n.world.spots.werkstatt_inside, dt, 3);
        n.char.play('idle', 0.3, { timeScale: 1.6 });
        n.root.rotation.y += Math.sin(t * 4.6) * dt * 0.6;
        if (Math.random() < dt * 0.05 && !n.bubble) n.say(pick([{ de: 'Ey mann… der Bass! Respekt!', en: 'Hey man… that bass! Respect!' }, { de: 'Werkstatt-Radio, bester Sender.', en: 'Workshop radio, best station.' }, { de: '*nickt im Takt*', en: '*nods to the beat*' }]), 3);
        if (n.stateT <= 0) { n.state = 'wander'; n.stateT = 20 + Math.random() * 20; }
        break;
      case 'kungfu':
        if (n.char.current && !n.char.current.isRunning() || n.kfT === undefined || n.kfT <= 0) {
          if ((n.kfMoves = (n.kfMoves || 0) + 1) > 5) { n.kfMoves = 0; n.state = 'wander'; if (Math.random() < 0.5) n.say({ de: 'HIYAAA! …Prost.', en: 'HIYAAA! …Cheers.' }, 2.5); break; }
          n.char.play(pick(['punchL', 'punchR', 'kickL', 'kickR', 'slash']), 0.1, { once: true });
          n.kfT = 0.9;
        }
        n.kfT -= dt;
        break;
      case 'wander':
      default: {
        if (n.stateT <= 0 && n.state === 'wander') { const roll = Math.random(); n.state = roll < 0.3 && n.world.spots.werkstatt_seat ? 'goWerkstatt' : roll < 0.6 && n.world.spots.zdenko_seat ? 'goHut' : 'goSit'; n.stateT = roll < 0.6 ? 90 : 60; break; }
        if (n.toPlayer < 3) {
          n.char.faceTowards(player.position, dt);
          n.char.play('idle');
          if (Math.random() < dt * 0.07) { n.state = 'kungfu'; n.kfT = 0; n.kfMoves = 0; if (Math.random() < 0.5) n.say(pick(n.def.lines), 3); }
          break;
        }
        if (n.wait > 0) {
          n.wait -= dt;
          n.char.play('idle');
          if (Math.random() < dt * 0.25) { n.state = 'kungfu'; n.kfT = 0; n.kfMoves = 0; }
          break;
        }
        if (!n.target) n.target = n.pickWanderTarget(35, table);
        // drunk sway
        n.root.rotation.y += Math.sin(t * 3) * dt * 0.8;
        const r = n.walkTo(n.target, dt, 1.3);
        if (r) { n.target = null; n.wait = 2 + Math.random() * 4; }
        if (n.state !== 'wander' && n.state !== 'goSit' && n.state !== 'kungfu') n.state = 'wander';
        break;
      }
    }
  },

  // Sabse guards the kitchen; the rules are enforced by Game.checkKitchen().
  kitchen(n, t, dt, { player }) {
    if (n.angryT > 0) {
      n.angryT -= dt;
      n.char.faceTowards(player.position, dt, 10);
      return;
    }
    BEHAVIORS.wander(n, t, dt, { player });
  },

  mechanic(n, t, dt, ctx) {
    BEHAVIORS.wander(n, t, dt, ctx);
  },

  // Schwarzhuber: strolls across his meadow, stops at Zdenko & Thompsen's bench for a while
  farmer(n, t, dt, { player }) {
    if (n.greetCheck(dt, player, { going: !!n.target && !(n.wait > 0) })) return;
    if (n.toPlayer < 3.5 && !n.snub) { n.char.faceTowards(player.position, dt); n.char.play('idle'); return; }
    if (n.wait > 0) {
      n.wait -= dt;
      if (n.atBench) {
        n.char.faceTowards(n.world.spots.chill, dt, 3);
        if (Math.random() < dt * 0.06 && !n.bubble) n.say(pick(n.def.benchLines || n.def.lines), 3.5);
      }
      n.char.play('idle');
      return;
    }
    if (!n.target) {
      n.routeIdx = (n.routeIdx + 1) % n.def.route.length;
      const name = n.def.route[n.routeIdx];
      n.atBench = name === 'chill';
      n.target = n.resolveSpot(name);
      if (!n.target) return;
      if (n.atBench) { n.target.x += 1.6; n.target.z += 1.2; } else { n.target.x += (Math.random() - 0.5) * 8; n.target.z += (Math.random() - 0.5) * 8; }
    }
    const r = n.walkTo(n.target, dt, 1.35);
    if (r) { n.target = null; n.wait = n.atBench ? 40 + Math.random() * 30 : 5 + Math.random() * 6; }
  },

  // Narnia crew: busy on their plot, hammering most of the time
  builder(n, t, dt, { player }) {
    if (n.greetCheck(dt, player, { busy: n.wait > 0 })) return;
    if (n.toPlayer < 3 && !n.snub) { n.char.faceTowards(player.position, dt); n.char.play('idle'); return; }
    if (n.wait > 0) {
      n.wait -= dt;
      if (n.lookAt) n.char.faceTowards(n.lookAt, dt, 4);
      if (n.workAnim) n.doWork(); else n.char.play('idle');
      return;
    }
    if (!n.target) n.target = n.pickWanderTarget();
    const r = n.walkTo(n.target, dt, 1.8);
    if (r) {
      n.target = null;
      n.workAnim = Math.random() < 0.85;
      n.wait = 4 + Math.random() * 7;
      n.lookAt = n.resolveSpot(n.def.home);
    }
  },

  // Fire island: practise with flow toys on the stage in front of Shiva, sometimes build the space
  flow(n, t, dt, { player, world }) {
    if (n.state !== 'flow' && n.state !== 'fbuild') { n.state = Math.random() < 0.7 ? 'flow' : 'fbuild'; n.stateT = 10 + Math.random() * 20; }
    n.stateT -= dt;
    const w = n.world;
    if (n.state === 'flow') {
      if (!n.atSlot) {
        n.char.setFlow(null);
        const r = n.walkTo(n.home, dt, 1.8);
        if (r) n.atSlot = true;
        if (r === 'stuck') n.atSlot = true;
        return;
      }
      n.char.setFlow(n.def.toy);
      n.char.setFlowFire(w.night > 0.45);
      n.char.play('idle');
      // turn slowly around the stage centre, facing out to the (future) audience
      const c = w.spots.fire_stage || n.home;
      const out = Math.atan2(n.position.x - c.x, n.position.z - c.z);
      n.char.turnTo(out + Math.sin(t * 0.3 + n.home.x) * 0.9, dt, 1.5);
      if (n.stateT <= 0) { n.state = 'fbuild'; n.stateT = 12 + Math.random() * 12; n.atSlot = false; n.target = null; n.char.setFlow(null); }
    } else {
      n.char.setFlow(null);
      if (n.wait > 0) { n.wait -= dt; n.doWork(); }
      else {
        if (!n.target) n.target = n.pickWanderTarget(9, w.spots.plot_firespace || n.home);
        const r = n.walkTo(n.target, dt, 1.7);
        if (r) { n.target = null; n.wait = 3 + Math.random() * 4; }
      }
      if (n.stateT <= 0) { n.state = 'flow'; n.stateT = 25 + Math.random() * 25; n.target = null; n.wait = 0; }
    }
  },
};

export class NPCManager {
  constructor(world) {
    this.world = world;
    this.map = new Map();
    this.campers = [];
  }

  /** Create the NPCs in small batches (each is a skinned character) so loading never freezes the page. */
  async populate(breathe = async () => {}) {
    let i = 0;
    for (const def of NPCS) {
      this.map.set(def.id, new NPC(def, this.world, this));
      if (++i % 12 === 0) await breathe('npcs');
    }
  }
  get(id) { return this.map.get(id); }
  get all() { return [...this.map.values()]; }

  /** Somewhere on the festival ground that isn't inside a structure. */
  randomFestivalSpot() {
    const pts = AREAS.festival;
    const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const nav = this.world.nav;
    for (let k = 0; k < 30; k++) {
      const x = x0 + Math.random() * (x1 - x0), z = z0 + Math.random() * (z1 - z0);
      if (!inPolyXZ(x, z, pts) || nav?.blockedAt(x, z)) continue;
      return new THREE.Vector3(x, 0, z);
    }
    return null;
  }

  randomCampSpot() {
    const spots = this.world.campSpots;
    if (!spots?.length) return null;
    return spots[Math.floor(Math.random() * spots.length)].clone();
  }

  /** More volunteers show up as the build progresses. */
  setCrowd(n) {
    n = Math.min(n, VOLUNTEERS.length); // only the explicit volunteers – no "Sina 2"
    while (this.campers.length < n) {
      const def = makeCamper(this.campers.length);
      const npc = new NPC(def, this.world, this);
      this.campers.push(npc);
      this.map.set(def.id, npc);
    }
  }

  /** Art workshop in the Künstlergasse: a few volunteers sit at the tables and paint. */
  setWorkshop(on) {
    const seats = ['kg_seat1', 'kg_seat2', 'kg_seat3', 'kg_seat4'];
    const busy = this.campers.filter((n) => n.workshopSeat);
    if (!on) {
      for (const n of busy) { n.def = n.workshopDef; n.home = n.workshopHome; n.workshopSeat = null; n.char.setSitting(false); n.target = null; }
      return;
    }
    const free = seats.filter((s) => !busy.some((n) => n.workshopSeat === s));
    const cands = this.campers.filter((n) => !n.workshopSeat && n.def.behavior === 'wander' && !n.incident && !n.task);
    for (const s of free) {
      const n = cands.shift();
      if (!n) break;
      n.workshopSeat = s;
      n.workshopDef = n.def;
      n.workshopHome = n.home;
      n.def = { ...n.def, behavior: 'sitter', face: 'kg_table', lines: [...n.def.lines, { de: 'Ich mal gerade meine Aura. Sie ist… lila. Glaub ich.', en: 'I\'m painting my aura. It\'s… purple. I think.' }, { de: 'Cosma sagt, es gibt kein Falsch in der Kunst. Bruno hat trotzdem was falsch gemacht.', en: 'Cosma says there\'s no wrong in art. Bruno still did something wrong.' }] };
      n.home = this.world.spots[s].clone();
      n.target = null;
    }
  }

  /** Show NPCs that only arrive later (e.g. Verena before the festival). */
  refreshAppear(qs) {
    for (const n of this.map.values()) {
      const h = n.def.homeAfter;
      const hDone = h && [].concat(h.quest || []).every((q) => qs.isDone(q)) && (!h.day || (qs.state.day || 1) >= h.day); // h.day: from that build day on
      if (h && hDone && !n.movedHome) {
        n.movedHome = true;
        const sp = this.world.spots[h.spot];
        if (sp) { n.home = new THREE.Vector3(sp.x + (h.offset?.[0] || 0), 0, sp.z + (h.offset?.[1] || 0)); if (h.set) n.defBefore = n.def; n.def = { ...n.def, radius: h.radius, ...(h.set || {}) }; n.target = null; }
      } else if (h && !hDone && n.movedHome) {
        n.movedHome = false; // new game
        if (n.defBefore) { n.def = n.defBefore; n.defBefore = null; n.target = null; }
        const sp = n.resolveSpot(n.def.home);
        if (sp) n.home = new THREE.Vector3(sp.x + (n.def.offset?.[0] || 0), 0, sp.z + (n.def.offset?.[1] || 0));
      }
      const a = n.def.appearAfter;
      const hidden = (!!a && !qs.isDone(a)) || !!n.away || !!n.gone; // away = off to the DIY store, gone = went home in the rain
      if (n.hidden !== hidden) { n.hidden = hidden; n.root.visible = !hidden; }
    }
  }

  /** Now and then someone walks over just to say hi (wave, hop) and then goes back to work. */
  updateVisitor(dt, ctx) {
    this.visitT = (this.visitT ?? 40) - dt;
    if (this.visitT > 0 || [...this.map.values()].some((n) => n.visit)) return;
    this.visitT = 70 + Math.random() * 80;
    const g = ctx.game;
    if (!g?.registered || g.ui?.dialogOpen || ctx.player.vehicle) return;
    const cands = [...this.map.values()].filter((n) => n.def.behavior === 'wander' && !n.hidden && !n.task && !n.incident && !n.talking && !n.party && !n.char.sitting && n.toPlayer > 8 && n.toPlayer < 30);
    if (cands.length) cands[Math.floor(Math.random() * cands.length)].visit = { t: 0 };
  }

  update(t, dt, ctx) {
    this.playerPos = ctx.player.position;
    // at most two people stop and stand with you – no crowd
    this.attending = new Set([...(this.attending || [])].filter((n) => n.toPlayer < 4.5 && !n.hidden && !n.task && !n.incident));
    this.updateVisitor(dt, ctx);
    let nb = 0;
    for (const n of this.map.values()) if (n.bubble && n.toPlayer < 18) nb++;
    this.nearBubbles = nb;
    if (this.world.nav) this.world.nav.budget = 6; // ms of pathfinding per frame
    for (const n of this.map.values()) {
      // cheap LOD: far away NPCs update less often
      const d = n.position.distanceTo(ctx.player.position);
      if (d > 110) {
        n._acc = (n._acc || 0) + dt;
        if (n._acc < 0.3) continue;
        n.update(t, n._acc, ctx);
        n._acc = 0;
        continue;
      }
      n.update(t, dt, ctx);
    }
  }
}
