/*
 * Flick Football - deterministic overhead-play physics.
 * The same fixed-step engine runs on the server and in each browser.
 */
(function (g) {
  'use strict';

  const W = 360;
  const H = 640;
  const GW = [115, 245];
  const BALL_INDEX = 10;
  const BALL_RADIUS = 11;
  const DISC_RADIUS = 22;
  const POST_RADIUS = 5;
  const GOALPOST_BALL_RESTITUTION = 0.72;
  const GOALPOST_DISC_RESTITUTION = 0.54;

  // Velocities are pixels per 1/180-second physics tick.
  // The ball has lower rolling resistance than the heavier player discs.
  const BALL_DRAG = 0.990;
  const DISC_DRAG = 0.985;
  const BALL_SPIN_DRAG = 0.92;
  const DISC_SPIN_DRAG = 0.94;
  const STOP_SPEED = 0.035;
  const STOP_SPIN = 0.003;
  const MAX_BALL_SPEED = 9;
  const MAX_DISC_SPEED = 7;

  // Impacts lose energy instead of behaving like hard pinball rebounds.
  const DISC_RESTITUTION = 0.58;
  const BALL_RESTITUTION = 0.66;
  const WALL_DISC_RESTITUTION = 0.54;
  const WALL_BALL_RESTITUTION = 0.62;
  const CONTACT_FRICTION = 0.24;
  const WALL_FRICTION = 0.30;
  const WALL_TANGENT_FRICTION = 0.96;
  const POSITION_SLOP = 0.035;
  const POSITION_CORRECTION = 0.78;
  const COLLISION_PASSES = 4;
  const MOTION_SUBSTEPS = 4;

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
  const inertiaOf = p => 0.5 * massOf(p) * radiusOf(p) * radiusOf(p);

  function makePiece(x, y, i, homeX = x, homeY = y) {
    const ball = i === BALL_INDEX;
    return {
      x: finite(x),
      y: finite(y),
      homeX: finite(homeX, x),
      homeY: finite(homeY, y),
      vx: 0,
      vy: 0,
      angle: 0,
      omega: 0,
      r: ball ? BALL_RADIUS : DISC_RADIUS,
      m: ball ? 0.42 : 1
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
    return positions.map(([x, y], i) => makePiece(x, y, i, x, y));
  }

  // Keep the existing network format so old clients and server messages remain compatible.
  function ser(pieces) {
    return pieces.flatMap(p => [
      Number(finite(p.x).toFixed(2)),
      Number(finite(p.y).toFixed(2))
    ]);
  }

  function de(values, formIndex = 0) {
    const formation = mk(formIndex);
    return formation.map((piece, i) => {
      const x = values && values.length > i * 2 ? finite(Number(values[i * 2])) : piece.homeX;
      const y = values && values.length > i * 2 + 1 ? finite(Number(values[i * 2 + 1])) : piece.homeY;
      piece.x = x;
      piece.y = y;
      return piece;
    });
  }

  function speedSquared(p) {
    return p.vx * p.vx + p.vy * p.vy;
  }

  function moving(pieces) {
    const threshold2 = STOP_SPEED * STOP_SPEED;
    return pieces.some(p =>
      speedSquared(p) > threshold2 || Math.abs(finite(p.omega)) > STOP_SPIN
    );
  }

  function limitSpeed(p) {
    const max = isBall(p) ? MAX_BALL_SPEED : MAX_DISC_SPEED;
    const s2 = speedSquared(p);
    if (s2 > max * max) {
      const k = max / Math.sqrt(s2);
      p.vx *= k;
      p.vy *= k;
    }
    p.omega = clamp(finite(p.omega), -0.45, 0.45);
  }

  function applyImpulse(p, ix, iy) {
    const invMass = invMassOf(p);
    p.vx += ix * invMass;
    p.vy += iy * invMass;
  }

  function reflectFromNormal(p, nx, ny, restitution, friction = WALL_FRICTION) {
    const vn = p.vx * nx + p.vy * ny;
    if (vn >= 0) return;

    const invMass = invMassOf(p);
    const normalImpulse = -(1 + restitution) * vn / invMass;

    // Normal impact.
    applyImpulse(p, (1 + restitution) * -vn * nx * massOf(p),
                    (1 + restitution) * -vn * ny * massOf(p));

    // Tangential friction couples sliding motion to the token/ball's rotation.
    const tx = -ny;
    const ty = nx;
    const r = radiusOf(p);
    const inertia = inertiaOf(p);
    const tangentSpeed = p.vx * tx + p.vy * ty - finite(p.omega) * r;
    const tangentMass = invMass + (r * r) / inertia;
    let jt = -tangentSpeed / tangentMass;
    jt = clamp(jt, -normalImpulse * friction, normalImpulse * friction);

    applyImpulse(p, jt * tx, jt * ty);
    p.omega -= jt * r / inertia;
  }

  function returnPlayerToHome(p) {
    // This one disc returns on its own; the other ten pieces are untouched.
    p.x = finite(p.homeX, W / 2);
    p.y = finite(p.homeY, H / 2);
    p.vx = 0;
    p.vy = 0;
    p.angle = 0;
    p.omega = 0;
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

    // A full-size circle must fit between both posts before it can enter.
    const inGoalLane =
      p.x > GW[0] + r + POST_RADIUS &&
      p.x < GW[1] - r - POST_RADIUS;

    if (inGoalLane && !ball) {
      // Once the disc centre passes the goal line, more than half its
      // circular area is inside the goal. Return only this disc to formation.
      if (p.y < -0.001 || p.y > H + 0.001) returnPlayerToHome(p);
      return;
    }

    if (inGoalLane && ball) return;

    if (p.y < r) {
      p.y = r;
      reflectFromNormal(p, 0, 1, wallRestitution);
    } else if (p.y > H - r) {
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
    const restitution = isBall(ball)
      ? GOALPOST_BALL_RESTITUTION
      : GOALPOST_DISC_RESTITUTION;
    const friction = isBall(ball) ? 0.18 : 0.28;
    reflectFromNormal(ball, nx, ny, restitution, friction);
  }

  function collideGoalPosts(p) {
    // The posts are fixed circular obstacles. Both balls and player discs
    // use the same mass/inertia-aware contact impulse response.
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

    // Separate overlapping circles without creating extra kinetic energy.
    const penetration = Math.max(0, minDist - d - POSITION_SLOP);
    if (penetration > 0) {
      const correction = penetration * POSITION_CORRECTION / invSum;
      a.x -= nx * correction * invA;
      a.y -= ny * correction * invA;
      b.x += nx * correction * invB;
      b.y += ny * correction * invB;
    }

    const tx = -ny;
    const ty = nx;
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const normalVelocity = rvx * nx + rvy * ny;
    if (normalVelocity >= 0) return;

    // The normal impulse transfers momentum according to each piece's mass.
    const restitution = (isBall(a) || isBall(b))
      ? BALL_RESTITUTION : DISC_RESTITUTION;
    const normalImpulse = -(1 + restitution) * normalVelocity / invSum;
    const ix = normalImpulse * nx;
    const iy = normalImpulse * ny;

    a.vx -= ix * invA;
    a.vy -= iy * invA;
    b.vx += ix * invB;
    b.vy += iy * invB;

    // Coulomb-limited tangential impulse. This also transfers spin at contact.
    const ra = radiusOf(a);
    const rb = radiusOf(b);
    const iaMoment = inertiaOf(a);
    const ibMoment = inertiaOf(b);
    const tangentVelocity =
      (b.vx - a.vx) * tx +
      (b.vy - a.vy) * ty -
      finite(a.omega) * ra -
      finite(b.omega) * rb;
    const tangentMass =
      invA + invB +
      (ra * ra) / iaMoment +
      (rb * rb) / ibMoment;

    let tangentImpulse = -tangentVelocity / tangentMass;
    const friction = (isBall(a) || isBall(b)) ? CONTACT_FRICTION : CONTACT_FRICTION * 0.75;
    tangentImpulse = clamp(
      tangentImpulse,
      -normalImpulse * friction,
      normalImpulse * friction
    );

    const tix = tangentImpulse * tx;
    const tiy = tangentImpulse * ty;
    a.vx -= tix * invA;
    a.vy -= tiy * invA;
    b.vx += tix * invB;
    b.vy += tiy * invB;
    a.omega -= tangentImpulse * ra / iaMoment;
    b.omega -= tangentImpulse * rb / ibMoment;
  }

  function applyRollingResistance(p) {
    const speed = Math.sqrt(speedSquared(p));
    if (speed <= STOP_SPEED) {
      p.vx = 0;
      p.vy = 0;
    } else {
      const drag = isBall(p) ? BALL_DRAG : DISC_DRAG;
      p.vx *= drag;
      p.vy *= drag;
    }

    const spinDrag = isBall(p) ? BALL_SPIN_DRAG : DISC_SPIN_DRAG;
    p.omega = finite(p.omega) * spinDrag;
    if (Math.abs(p.omega) <= STOP_SPIN) p.omega = 0;
  }

  function goalScored(ball) {
    const clearX = GW[0] + BALL_RADIUS + POST_RADIUS;
    const clearRight = GW[1] - BALL_RADIUS - POST_RADIUS;
    const betweenPosts = ball.x > clearX && ball.x < clearRight;
    if (!betweenPosts) return 0;

    // Award a goal only after the whole ball has crossed the end line.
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
      p.angle = finite(p.angle);
      p.omega = finite(p.omega);
      limitSpeed(p);
    }

    // Four smaller moves per fixed physics tick reduce tunnelling during hits.
    for (let slice = 0; slice < MOTION_SUBSTEPS; slice++) {
      for (const p of pieces) {
        p.x += p.vx / MOTION_SUBSTEPS;
        p.y += p.vy / MOTION_SUBSTEPS;
        p.angle += p.omega / MOTION_SUBSTEPS;
        containInField(p);
        collideGoalPosts(p);
        containInField(p);
      }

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
