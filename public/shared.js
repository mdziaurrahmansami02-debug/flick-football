/*
 * Flick Football Tournament - shared deterministic physics engine
 * Keep this file beside the HTML file and use the same file on the game server.
 * Public FB API and serialized piece format are unchanged for compatibility.
 */
(function (g) {
  'use strict';

  const W = 360;
  const H = 640;
  const GW = [115, 245];
  const BALL_INDEX = 10;
  const BALL_RADIUS = 11;
  const DISC_RADIUS = 22;
  const POST_RADIUS = 4;

  // Velocities are measured in pixels per physics tick (the client runs 180 ticks/s).
  // The ball rolls farther than a token, while tokens lose speed more quickly.
  const BALL_DRAG = 0.982;
  const DISC_DRAG = 0.966;
  const STOP_SPEED = 0.035;
  const MAX_BALL_SPEED = 22;
  const MAX_DISC_SPEED = 16;

  // Softer, controlled impacts prevent the game from feeling like pinball.
  const DISC_RESTITUTION = 0.82;
  const BALL_RESTITUTION = 0.78;
  const WALL_DISC_RESTITUTION = 0.74;
  const WALL_BALL_RESTITUTION = 0.80;
  const CONTACT_FRICTION = 0.10;
  const WALL_TANGENT_FRICTION = 0.985;
  const POSITION_SLOP = 0.04;
  const POSITION_CORRECTION = 0.82;
  const COLLISION_PASSES = 3;
  const MOTION_SUBSTEPS = 3;

  const FORMS = [
    ['2-3', [[130, 590], [230, 590], [90, 450], [180, 410], [270, 450]]],
    ['1-2-2', [[180, 595], [100, 510], [260, 510], [130, 420], [230, 420]]],
    ['2-1-2', [[110, 590], [250, 590], [180, 500], [90, 410], [270, 410]]],
    ['1-1-1-2', [[180, 595], [70, 520], [290, 520], [180, 450], [180, 385]]]
  ];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
  const isBall = p => p && p.m < 1;
  const massOf = p => Math.max(0.01, finite(p.m, 1));
  const invMassOf = p => 1 / massOf(p);
  const radiusOf = p => Math.max(1, finite(p.r, DISC_RADIUS));

  function makePiece(x, y, i) {
    const ball = i === BALL_INDEX;
    return {
      x: finite(x),
      y: finite(y),
      vx: 0,
      vy: 0,
      r: ball ? BALL_RADIUS : DISC_RADIUS,
      m: ball ? 0.62 : 1
    };
  }

  function mk(formIndex) {
    const fi = Number.isInteger(formIndex) && formIndex >= 0 && formIndex < FORMS.length
      ? formIndex : 0;
    const formation = FORMS[fi][1];
    const positions = [
      ...formation,
      ...formation.map(([x, y]) => [W - x, H - y]),
      [W / 2, H / 2]
    ];
    return positions.map(([x, y], i) => makePiece(x, y, i));
  }

  // The network protocol serializes only positions; retain its original 22-number layout.
  function ser(pieces) {
    return pieces.flatMap(p => [
      Number(finite(p.x).toFixed(2)),
      Number(finite(p.y).toFixed(2))
    ]);
  }

  function de(values) {
    return Array.from({ length: 11 }, (_, i) => {
      const x = values && values.length > i * 2 ? finite(Number(values[i * 2])) : W / 2;
      const y = values && values.length > i * 2 + 1 ? finite(Number(values[i * 2 + 1])) : H / 2;
      return makePiece(x, y, i);
    });
  }

  function speedSquared(p) {
    return p.vx * p.vx + p.vy * p.vy;
  }

  function moving(pieces) {
    const threshold2 = STOP_SPEED * STOP_SPEED;
    return pieces.some(p => speedSquared(p) > threshold2);
  }

  function limitSpeed(p) {
    const max = isBall(p) ? MAX_BALL_SPEED : MAX_DISC_SPEED;
    const s2 = speedSquared(p);
    if (s2 > max * max) {
      const k = max / Math.sqrt(s2);
      p.vx *= k;
      p.vy *= k;
    }
  }

  function reflectFromNormal(p, nx, ny, restitution, tangentFriction = WALL_TANGENT_FRICTION) {
    const vn = p.vx * nx + p.vy * ny;
    if (vn < 0) {
      // Remove the inward normal velocity, then apply the rebound.
      p.vx -= (1 + restitution) * vn * nx;
      p.vy -= (1 + restitution) * vn * ny;
      const tx = -ny;
      const ty = nx;
      const vt = p.vx * tx + p.vy * ty;
      const targetVt = vt * tangentFriction;
      p.vx += (targetVt - vt) * tx;
      p.vy += (targetVt - vt) * ty;
    }
  }

  function containInField(p) {
    const r = radiusOf(p);
    const ball = isBall(p);
    const wallRestitution = ball ? WALL_BALL_RESTITUTION : WALL_DISC_RESTITUTION;

    if (p.x < r) {
      p.x = r;
      reflectFromNormal(p, 1, 0, wallRestitution);
    } else if (p.x > W - r) {
      p.x = W - r;
      reflectFromNormal(p, -1, 0, wallRestitution);
    }

    // Only the ball can pass through the two goal mouths. The posts themselves
    // are handled as circular obstacles below.
    const inGoalLane = ball && p.x > GW[0] + POST_RADIUS && p.x < GW[1] - POST_RADIUS;
    if (!inGoalLane && p.y < r) {
      p.y = r;
      reflectFromNormal(p, 0, 1, wallRestitution);
    } else if (!inGoalLane && p.y > H - r) {
      p.y = H - r;
      reflectFromNormal(p, 0, -1, wallRestitution);
    }
  }

  function resolveStaticPost(ball, postX, postY) {
    const dx = ball.x - postX;
    const dy = ball.y - postY;
    const minDist = radiusOf(ball) + POST_RADIUS;
    const d2 = dx * dx + dy * dy;
    if (d2 >= minDist * minDist) return;

    let d, nx, ny;
    if (d2 < 1e-10) {
      d = 0;
      nx = 0;
      ny = postY < H / 2 ? 1 : -1;
    } else {
      d = Math.sqrt(d2);
      nx = dx / d;
      ny = dy / d;
    }

    const overlap = minDist - d;
    ball.x += nx * overlap;
    ball.y += ny * overlap;
    reflectFromNormal(ball, nx, ny, 0.76, 0.97);
  }

  function collideGoalPosts(p) {
    if (!isBall(p)) return;
    resolveStaticPost(p, GW[0], 0);
    resolveStaticPost(p, GW[1], 0);
    resolveStaticPost(p, GW[0], H);
    resolveStaticPost(p, GW[1], H);
  }

  function resolvePair(a, b, ia, ib) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const minDist = radiusOf(a) + radiusOf(b);
    const d2 = dx * dx + dy * dy;
    if (d2 >= minDist * minDist) return;

    let d, nx, ny;
    if (d2 < 1e-10) {
      // Deterministic fallback for perfectly coincident centers.
      d = 0;
      const flip = ((ia * 17 + ib * 31) & 1) ? 1 : -1;
      nx = flip;
      ny = 0;
    } else {
      d = Math.sqrt(d2);
      nx = dx / d;
      ny = dy / d;
    }

    const invA = invMassOf(a);
    const invB = invMassOf(b);
    const invSum = invA + invB;
    if (invSum <= 0) return;

    // Positional correction removes overlap without injecting extra velocity.
    const penetration = Math.max(0, minDist - d - POSITION_SLOP);
    if (penetration > 0) {
      const correction = penetration * POSITION_CORRECTION / invSum;
      a.x -= nx * correction * invA;
      a.y -= ny * correction * invA;
      b.x += nx * correction * invB;
      b.y += ny * correction * invB;
    }

    // Normal impulse: restitution is lower for ball/token contact than for token/token.
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const normalVelocity = rvx * nx + rvy * ny;
    if (normalVelocity >= 0) return;

    const restitution = (isBall(a) || isBall(b))
      ? BALL_RESTITUTION : DISC_RESTITUTION;
    const impulse = -(1 + restitution) * normalVelocity / invSum;
    const ix = impulse * nx;
    const iy = impulse * ny;
    a.vx -= ix * invA;
    a.vy -= iy * invA;
    b.vx += ix * invB;
    b.vy += iy * invB;

    // A small tangential impulse prevents perfectly frictionless, pinball-like hits.
    const tx = -ny;
    const ty = nx;
    const tangentVelocity = (b.vx - a.vx) * tx + (b.vy - a.vy) * ty;
    let tangentImpulse = -tangentVelocity / invSum;
    const maxTangentImpulse = impulse * CONTACT_FRICTION;
    tangentImpulse = clamp(tangentImpulse, -maxTangentImpulse, maxTangentImpulse);
    const tix = tangentImpulse * tx;
    const tiy = tangentImpulse * ty;
    a.vx -= tix * invA;
    a.vy -= tiy * invA;
    b.vx += tix * invB;
    b.vy += tiy * invB;
  }

  function applyRollingResistance(p) {
    let speed = Math.sqrt(speedSquared(p));
    if (speed <= STOP_SPEED) {
      p.vx = 0;
      p.vy = 0;
      return;
    }

    const drag = isBall(p) ? BALL_DRAG : DISC_DRAG;
    p.vx *= drag;
    p.vy *= drag;
    speed = Math.sqrt(speedSquared(p));
    if (speed <= STOP_SPEED) {
      p.vx = 0;
      p.vy = 0;
    }
  }

  function goalScored(ball) {
    const clearX = GW[0] + BALL_RADIUS + POST_RADIUS;
    const clearRight = GW[1] - BALL_RADIUS - POST_RADIUS;
    const betweenPosts = ball.x > clearX && ball.x < clearRight;
    if (!betweenPosts) return 0;

    // Require the whole ball to cross the end line before awarding a goal.
    if (ball.y < -BALL_RADIUS) return 1;
    if (ball.y > H + BALL_RADIUS) return 2;
    return 0;
  }

  function step(pieces) {
    if (!Array.isArray(pieces) || pieces.length !== 11) return 0;

    for (const p of pieces) {
      p.x = finite(p.x, W / 2);
      p.y = finite(p.y, H / 2);
      p.vx = finite(p.vx);
      p.vy = finite(p.vy);
      limitSpeed(p);
    }

    // Split each 1/180-second tick into smaller motion slices. This greatly
    // reduces fast-piece tunnelling through the ball or another token.
    for (let slice = 0; slice < MOTION_SUBSTEPS; slice++) {
      for (const p of pieces) {
        p.x += p.vx / MOTION_SUBSTEPS;
        p.y += p.vy / MOTION_SUBSTEPS;
        containInField(p);
        collideGoalPosts(p);
        containInField(p);
      }

      // Multiple light passes settle crowded groups more reliably than a single
      // pair sweep, especially when three or more pieces meet at once.
      for (let pass = 0; pass < COLLISION_PASSES; pass++) {
        for (let i = 0; i < pieces.length; i++) {
          for (let j = i + 1; j < pieces.length; j++) {
            resolvePair(pieces[i], pieces[j], i, j);
          }
        }
        for (const p of pieces) containInField(p);
      }

      const goal = goalScored(pieces[BALL_INDEX]);
      if (goal) return goal;
    }

    for (const p of pieces) {
      limitSpeed(p);
      applyRollingResistance(p);
    }

    return 0;
  }

  g.FB = { W, H, GW, FORMS, mk, ser, de, moving, step };
})(typeof window !== 'undefined' ? window : module.exports);
