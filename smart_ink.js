/**
 * PharmaCode Universal Smart Ink & Geometric Shape Engine
 * Combines:
 *  - Perfect-Freehand (Excalidraw/tldraw tapered pressure-simulated ink)
 *  - Uniform Perimeter Resampling + Multi-Epsilon Ramer-Douglas-Peucker Simplification
 *  - Geometric Competition Classifier:
 *      Closed: Circle, Ellipse (Axis & Tilted), Triangle (Right / Isosceles / Free),
 *              Square, Tilted Square, Rectangle, Diamond / Rhombus, Parallelogram,
 *              Trapezoid, Pentagon / House, Hexagon (Benzene / Cyclohexane Ring),
 *              Octagon, 5-Point Star, Heart, Cloud, and Crisp Closed Polygons
 *      Open:   Line (angle-snapped), Single-Stroke Arrow, Curved Arrow, Checkmark,
 *              Circular Arc / Bracket, Crisp 2-Leg Angle / Chevron
 */
(function (global) {
  "use strict";

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function pathLength(pts) {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
    return len;
  }

  function getBBox(pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  function polygonArea(pts) {
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area += a.x * b.y - b.x * a.y;
    }
    return Math.abs(area) / 2;
  }

  function resampleCount(pts, count = 48) {
    if (pts.length < 2) return pts.slice();
    const total = pathLength(pts);
    if (total < 1e-3) return pts.slice();
    const step = total / (count - 1);
    const src = pts.map((p) => ({ x: p.x, y: p.y }));
    const out = [src[0]];
    let accum = 0;
    for (let i = 1; i < src.length; i++) {
      let prev = src[i - 1];
      let curr = src[i];
      let seg = dist(prev, curr);
      while (accum + seg >= step) {
        const t = (step - accum) / Math.max(seg, 1e-6);
        const nx = prev.x + t * (curr.x - prev.x);
        const ny = prev.y + t * (curr.y - prev.y);
        const np = { x: nx, y: ny };
        out.push(np);
        prev = np;
        seg = dist(prev, curr);
        accum = 0;
        if (out.length >= count) return out;
      }
      accum += seg;
    }
    while (out.length < count) out.push({ ...src[src.length - 1] });
    return out;
  }

  function resamplePoints(pts, minStep = 2.5) {
    if (pts.length < 3) return pts.slice();
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      if (dist(out[out.length - 1], pts[i]) >= minStep) out.push(pts[i]);
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  function sqSegDist(p, p1, p2) {
    let x = p1.x, y = p1.y;
    const dx = p2.x - x, dy = p2.y - y;
    if (dx !== 0 || dy !== 0) {
      const t = Math.max(0, Math.min(1, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy)));
      x += dx * t;
      y += dy * t;
    }
    return (p.x - x) ** 2 + (p.y - y) ** 2;
  }

  function rdp(points, epsilon) {
    if (points.length <= 2) return points.slice();
    let maxSq = 0, idx = 0;
    const end = points.length - 1;
    for (let i = 1; i < end; i++) {
      const sq = sqSegDist(points[i], points[0], points[end]);
      if (sq > maxSq) { maxSq = sq; idx = i; }
    }
    if (maxSq > epsilon * epsilon) {
      const left = rdp(points.slice(0, idx + 1), epsilon);
      const right = rdp(points.slice(idx), epsilon);
      return left.slice(0, -1).concat(right);
    }
    return [points[0], points[end]];
  }

  function angleBetween(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y;
    const v2x = c.x - b.x, v2y = c.y - b.y;
    const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
    if (m1 < 1e-4 || m2 < 1e-4) return Math.PI;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
    return Math.acos(cos);
  }

  function convexHull(points) {
    const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    if (pts.length <= 2) return pts;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  function cleanClosedCorners(verts, minEdgeLen, maxCornerAngle = 2.66) {
    let ring = verts.slice();
    if (ring.length > 2 && dist(ring[0], ring[ring.length - 1]) < minEdgeLen) {
      ring.pop();
    }
    let merged = true;
    while (merged && ring.length > 3) {
      merged = false;
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        if (dist(ring[i], ring[j]) < minEdgeLen) {
          ring[i] = { x: (ring[i].x + ring[j].x) / 2, y: (ring[i].y + ring[j].y) / 2 };
          ring.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
    // Only prune near-collinear bends (>152 deg) so Octagon (135 deg) & Hexagon (120 deg) corners survive!
    let pruned = true;
    while (pruned && ring.length > 3) {
      pruned = false;
      for (let i = 0; i < ring.length; i++) {
        const prev = ring[(i - 1 + ring.length) % ring.length];
        const curr = ring[i];
        const next = ring[(i + 1) % ring.length];
        if (angleBetween(prev, curr, next) > maxCornerAngle) {
          ring.splice(i, 1);
          pruned = true;
          break;
        }
      }
    }
    return ring;
  }

  function findBestPolygonCorners(uPts, maxDim) {
    // Rotate points so seam doesn't sit on a corner if possible, or clean seam via cleanClosedCorners
    const epsCandidates = [0.022, 0.034, 0.048, 0.068];
    let best = null;
    for (const factor of epsCandidates) {
      const eps = Math.max(4.5, maxDim * factor);
      const simp = rdp(uPts, eps);
      const corners = cleanClosedCorners(simp, Math.max(10, maxDim * 0.095), 2.68);
      const err = polyMeanError(uPts, corners);
      // Light parsimony penalty so extra noisy vertices don't beat clean polygons, yet 8-gon Octagons still win cleanly
      const score = err + corners.length * (maxDim * 0.0022);
      if (!best || score < best.score) best = { corners, err, score };
    }
    return best;
  }

  function polyMeanError(pts, poly) {
    if (!poly || poly.length < 3) return Infinity;
    let sum = 0;
    for (const p of pts) {
      let best = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const sq = sqSegDist(p, poly[i], poly[(i + 1) % poly.length]);
        if (sq < best) best = sq;
      }
      sum += Math.sqrt(best);
    }
    return sum / pts.length;
  }

  function fitCircleKasa(pts) {
    const n = pts.length;
    if (n < 5) return null;
    let mx = 0, my = 0;
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= n; my /= n;
    let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const p of pts) {
      const u = p.x - mx, v = p.y - my;
      const u2 = u * u, v2 = v * v;
      suu += u2; suv += u * v; svv += v2;
      suuu += u2 * u; svvv += v2 * v;
      suvv += u * v2; svuu += v * u2;
    }
    const det = 2 * (suu * svv - suv * suv);
    if (Math.abs(det) < 1e-5) return null;
    const b1 = suuu + suvv, b2 = svvv + svuu;
    const uc = (b1 * svv - b2 * suv) / det;
    const vc = (suu * b2 - suv * b1) / det;
    const cx = mx + uc, cy = my + vc;
    let rSum = 0;
    for (const p of pts) rSum += Math.hypot(p.x - cx, p.y - cy);
    const r = rSum / n;
    let err = 0;
    for (const p of pts) err += Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
    return { cx, cy, r, meanErr: err / n };
  }

  function fitOrientedEllipse(uPts) {
    const n = uPts.length;
    let cx = 0, cy = 0;
    for (const p of uPts) { cx += p.x; cy += p.y; }
    cx /= n; cy /= n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (const p of uPts) {
      const dx = p.x - cx, dy = p.y - cy;
      cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
    }
    cxx /= n; cyy /= n; cxy /= n;
    const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const cos = Math.cos(-angle), sin = Math.sin(-angle);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of uPts) {
      const dx = p.x - cx, dy = p.y - cy;
      const u = dx * cos - dy * sin;
      const v = dx * sin + dy * cos;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const rx = Math.max(6, (maxU - minU) / 2);
    const ry = Math.max(6, (maxV - minV) / 2);
    const rcx = cx + ((minU + maxU) / 2) * Math.cos(angle) - ((minV + maxV) / 2) * Math.sin(angle);
    const rcy = cy + ((minU + maxU) / 2) * Math.sin(angle) + ((minV + maxV) / 2) * Math.cos(angle);
    let sumErr = 0;
    for (const p of uPts) {
      const dx = p.x - rcx, dy = p.y - rcy;
      const u = dx * cos - dy * sin;
      const v = dx * sin + dy * cos;
      const radial = Math.hypot(u / rx, v / ry);
      sumErr += Math.abs(radial - 1) * ((rx + ry) / 2);
    }
    return { cx: rcx, cy: rcy, rx, ry, rot: angle, meanErr: sumErr / n };
  }

  function makeRegularPolygonPts(cx, cy, r, sides, startAngle) {
    const out = [];
    for (let i = 0; i < sides; i++) {
      const a = startAngle + (i * Math.PI * 2) / sides;
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return out;
  }

  function fitRegularPolygon(uPts, sides) {
    let cx = 0, cy = 0;
    for (const p of uPts) { cx += p.x; cy += p.y; }
    cx /= uPts.length; cy /= uPts.length;
    let r = 0;
    for (const p of uPts) r += Math.hypot(p.x - cx, p.y - cy);
    r = Math.max(8, r / uPts.length);
    // Test 24 orientation steps around 2*PI/sides (covers flat-top, pointy-top, & custom tilt)
    let bestPts = null, bestErr = Infinity;
    const span = (Math.PI * 2) / sides;
    for (let s = 0; s < 24; s++) {
      const ang = -Math.PI / 2 + (s / 24) * span;
      const cand = makeRegularPolygonPts(cx, cy, r, sides, ang);
      const err = polyMeanError(uPts, cand);
      if (err < bestErr) { bestErr = err; bestPts = cand; }
    }
    return { pts: bestPts, err: bestErr, cx, cy, r };
  }

  function fitStar5(uPts, bbox) {
    const cx = (bbox.minX + bbox.maxX) / 2;
    const cy = (bbox.minY + bbox.maxY) / 2;
    const rx = bbox.w / 2, ry = bbox.h / 2;
    const outerR = (rx + ry) * 0.54;
    const innerR = outerR * 0.41;
    let bestPts = null, bestErr = Infinity;
    for (let rotStep = 0; rotStep < 12; rotStep++) {
      const baseA = -Math.PI / 2 + (rotStep - 6) * 0.05;
      const cand = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = baseA + (i * Math.PI) / 5;
        cand.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
      const err = polyMeanError(uPts, cand);
      if (err < bestErr) { bestErr = err; bestPts = cand; }
    }
    return { pts: bestPts, err: bestErr };
  }

  function makeHeartPoly(cx, cy, w, h) {
    const raw = [];
    for (let i = 0; i < 40; i++) {
      const t = (i / 40) * Math.PI * 2;
      const hx = 16 * Math.sin(t) ** 3;
      const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      raw.push({ x: hx, y: hy });
    }
    const rb = getBBox(raw);
    return raw.map((p) => ({
      x: cx - w / 2 + ((p.x - rb.minX) / Math.max(rb.w, 1e-4)) * w,
      y: cy - h / 2 + ((p.y - rb.minY) / Math.max(rb.h, 1e-4)) * h,
    }));
  }

  function isHeartShape(uPts, bbox, ellErr) {
    if (bbox.w < 24 || bbox.h < 24) return false;
    const midX = (bbox.minX + bbox.maxX) / 2;
    let topLeftY = Infinity, topRightY = Infinity, centerTopY = Infinity, bottomMinX = Infinity, bottomMaxX = -Infinity;
    for (const p of uPts) {
      if (p.x < midX - bbox.w * 0.10 && p.y < topLeftY) topLeftY = p.y;
      if (p.x > midX + bbox.w * 0.10 && p.y < topRightY) topRightY = p.y;
      if (Math.abs(p.x - midX) < bbox.w * 0.12 && p.y < bbox.minY + bbox.h * 0.52) {
        if (p.y < centerTopY) centerTopY = p.y;
      }
      if (p.y > bbox.maxY - bbox.h * 0.16) {
        if (p.x < bottomMinX) bottomMinX = p.x;
        if (p.x > bottomMaxX) bottomMaxX = p.x;
      }
    }
    const lobesMinY = Math.max(topLeftY, topRightY);
    const hasTopCleft = Number.isFinite(centerTopY) && centerTopY - lobesMinY > bbox.h * 0.045;
    const narrowBottom = bottomMaxX - bottomMinX < bbox.w * 0.42;
    if (!hasTopCleft || !narrowBottom) return false;
    const heartRef = makeHeartPoly(midX, (bbox.minY + bbox.maxY) / 2, bbox.w, bbox.h);
    const err = polyMeanError(uPts, heartRef);
    return err < Math.max(bbox.w, bbox.h) * 0.10 && err < ellErr * 0.92;
  }

  function makeCloudPathPx(cx, cy, w, h) {
    // Crisp 6-lobe balanced cloud outline
    const lobes = [
      { cx: -0.26 * w, cy: 0.04 * h, rx: 0.22 * w, ry: 0.28 * h },
      { cx: -0.06 * w, cy: -0.14 * h, rx: 0.24 * w, ry: 0.30 * h },
      { cx: 0.19 * w,  cy: -0.08 * h, rx: 0.22 * w, ry: 0.27 * h },
      { cx: 0.29 * w,  cy: 0.12 * h,  rx: 0.18 * w, ry: 0.22 * h },
      { cx: 0.06 * w,  cy: 0.20 * h,  rx: 0.25 * w, ry: 0.20 * h },
      { cx: -0.18 * w, cy: 0.19 * h,  rx: 0.20 * w, ry: 0.20 * h },
    ];
    const pts = [];
    for (const lb of lobes) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        pts.push({ x: cx + lb.cx + lb.rx * Math.cos(a), y: cy + lb.cy + lb.ry * Math.sin(a) });
      }
    }
    return { cx, cy, w, h, hull: convexHull(pts) };
  }

  function isCloudShape(uPts, bbox, corners, convexity) {
    if (convexity < 0.72 || convexity > 0.94 || corners.length < 6) return false;
    // Count inward radial concavities relative to centroid
    const cx = (bbox.minX + bbox.maxX) / 2, cy = (bbox.minY + bbox.maxY) / 2;
    const radii = uPts.map((p) => Math.hypot((p.x - cx) / Math.max(bbox.w * 0.5, 1), (p.y - cy) / Math.max(bbox.h * 0.5, 1)));
    let peaks = 0;
    for (let i = 0; i < radii.length; i++) {
      const p0 = radii[(i - 2 + radii.length) % radii.length];
      const p1 = radii[i];
      const p2 = radii[(i + 2) % radii.length];
      if (p1 > p0 + 0.04 && p1 > p2 + 0.04) peaks++;
    }
    return peaks >= 5 && bbox.w > bbox.h * 0.95;
  }

  function classifyQuad(corners, bbox, cx, cy) {
    const lens = [0, 1, 2, 3].map((i) => dist(corners[i], corners[(i + 1) % 4]));
    const angs = [0, 1, 2, 3].map((i) => angleBetween(corners[(i + 3) % 4], corners[i], corners[(i + 1) % 4]));
    const maxAngleDev90 = Math.max(...angs.map((a) => Math.abs(a - Math.PI / 2)));

    // Opposite edge directions (normalized mod PI)
    const dir = (a, b) => {
      let th = Math.atan2(b.y - a.y, b.x - a.x);
      while (th < 0) th += Math.PI;
      while (th >= Math.PI) th -= Math.PI;
      return th;
    };
    const angDiff = (t1, t2) => {
      const d = Math.abs(t1 - t2);
      return Math.min(d, Math.PI - d);
    };
    const d0 = dir(corners[0], corners[1]), d2 = dir(corners[2], corners[3]);
    const d1 = dir(corners[1], corners[2]), d3 = dir(corners[3], corners[0]);
    const opp02Parallel = angDiff(d0, d2) < 0.30;
    const opp13Parallel = angDiff(d1, d3) < 0.30;

    // 1. Diamond (all 4 vertices tightly on N/E/S/W axis midpoints; don't steal slightly tilted 90-deg squares!)
    let onAxisCount = 0;
    for (const c of corners) {
      if (Math.abs(c.x - cx) < bbox.w * 0.11 || Math.abs(c.y - cy) < bbox.h * 0.11) onAxisCount++;
    }
    const aspectBbox = bbox.w / Math.max(bbox.h, 1);
    if (onAxisCount >= 4 && (maxAngleDev90 > 0.18 || Math.abs(aspectBbox - 1) > 0.18 || Math.abs(corners[0].x - cx) < bbox.w * 0.09)) {
      return {
        type: "diamond",
        pts: [
          { x: cx, y: bbox.minY },
          { x: bbox.maxX, y: cy },
          { x: cx, y: bbox.maxY },
          { x: bbox.minX, y: cy },
        ],
      };
    }

    // 2. Square / Tilted Square / Rectangle (tight corner orthogonality <= ~14 deg so slanted Parallelograms stay Parallelograms)
    if (maxAngleDev90 < 0.25) {
      let bestLen = 0, theta = 0;
      for (let i = 0; i < 4; i++) {
        if (lens[i] > bestLen) {
          bestLen = lens[i];
          theta = Math.atan2(corners[(i + 1) % 4].y - corners[i].y, corners[(i + 1) % 4].x - corners[i].x);
        }
      }
      while (theta > Math.PI / 4) theta -= Math.PI / 2;
      while (theta <= -Math.PI / 4) theta += Math.PI / 2;

      if (Math.abs(theta) < 0.22) {
        const aspect = bbox.w / Math.max(bbox.h, 1);
        let rrx = bbox.minX, rry = bbox.minY, rrw = bbox.w, rrh = bbox.h;
        let label = "Rectangle";
        if (aspect >= 0.78 && aspect <= 1.28) {
          const side = (bbox.w + bbox.h) / 2;
          rrx = cx - side / 2; rry = cy - side / 2; rrw = side; rrh = side; label = "Square";
        }
        return { type: "rect", x: rrx, y: rry, w: rrw, h: rrh, label };
      }
      const cosT = Math.cos(-theta), sinT = Math.sin(-theta);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const p of corners) {
        const u = (p.x - cx) * cosT - (p.y - cy) * sinT;
        const v = (p.x - cx) * sinT + (p.y - cy) * cosT;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
      let w = maxU - minU, h = maxV - minV;
      const aspect = w / Math.max(h, 1);
      let label = "Rectangle";
      if (aspect >= 0.78 && aspect <= 1.28) { w = h = (w + h) / 2; label = "Square"; }
      const cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
      const cosB = Math.cos(theta), sinB = Math.sin(theta);
      const quad = [
        { u: cu - w / 2, v: cv - h / 2 },
        { u: cu + w / 2, v: cv - h / 2 },
        { u: cu + w / 2, v: cv + h / 2 },
        { u: cu - w / 2, v: cv + h / 2 },
      ].map((q) => ({ x: cx + q.u * cosB - q.v * sinB, y: cy + q.u * sinB + q.v * cosB }));
      return { type: "poly", pts: quad, label };
    }

    // 3. Parallelogram (both opposite pairs parallel & skewed)
    if (opp02Parallel && opp13Parallel) {
      const p0 = corners[0], p1 = corners[1], p2 = corners[2];
      const p3 = { x: p0.x + (p2.x - p1.x), y: p0.y + (p2.y - p1.y) };
      return { type: "poly", pts: [p0, p1, p2, p3], label: "Parallelogram" };
    }

    // 4. Trapezoid (one opposite pair parallel)
    if (opp02Parallel || opp13Parallel) {
      return { type: "poly", pts: corners, label: "Trapezoid" };
    }

    return { type: "poly", pts: corners, label: "Quad" };
  }

  function refineTriangle(corners) {
    // Check if any vertex is near 90 deg -> snap exact right-angle leg, else clean corners
    const pts = corners.map((p) => ({ ...p }));
    for (let i = 0; i < 3; i++) {
      const prev = pts[(i + 2) % 3], curr = pts[i], next = pts[(i + 1) % 3];
      const ang = angleBetween(prev, curr, next);
      if (Math.abs(ang - Math.PI / 2) < 0.22) {
        // Snap horizontally/vertically if legs are near axes
        if (Math.abs(prev.x - curr.x) < dist(prev, curr) * 0.22) prev.x = curr.x;
        if (Math.abs(next.y - curr.y) < dist(next, curr) * 0.22) next.y = curr.y;
        return { pts, label: "Right Triangle" };
      }
    }
    // Level nearly horizontal bottom edge
    for (let i = 0; i < 3; i++) {
      const a = pts[i], b = pts[(i + 1) % 3];
      if (Math.abs(a.y - b.y) < dist(a, b) * 0.14) {
        const avgY = (a.y + b.y) / 2;
        a.y = avgY; b.y = avgY;
      }
    }
    return { pts, label: "Triangle" };
  }

  function detectSingleStrokeArrow(pts) {
    if (pts.length < 8) return null;
    const total = pathLength(pts);
    if (total < 40) return null;
    // Look for a sharp >110 deg backtrack near the second half of the stroke (even with uneven speed)
    const cutStart = Math.floor(pts.length * 0.48);
    let sharpIdx = -1, minAng = Math.PI;
    for (let i = cutStart; i < pts.length - 2; i++) {
      const prev = pts[Math.max(0, i - 3)];
      const next = pts[Math.min(pts.length - 1, i + 2)];
      const ang = angleBetween(prev, pts[i], next);
      if (ang < minAng) { minAng = ang; sharpIdx = i; }
    }
    if (sharpIdx <= 0 || minAng > 1.25) return null; // > ~72 deg isn't an arrowhead fold
    const shaftLen = pathLength(pts.slice(0, sharpIdx + 1));
    const headLen = pathLength(pts.slice(sharpIdx));
    const shaftDirect = dist(pts[0], pts[sharpIdx]);
    if (shaftDirect / Math.max(shaftLen, 1) > 0.90 && headLen >= 8 && headLen <= shaftDirect * 0.45) {
      return { p1: pts[0], p2: pts[sharpIdx] };
    }
    return null;
  }

  function stabilizePoint(prevSmoothed, rawPt, level) {
    if (!prevSmoothed || level <= 0) return { x: rawPt.x, y: rawPt.y };
    const alpha = Math.max(0.28, 1 - level * 0.68);
    return {
      x: prevSmoothed.x + (rawPt.x - prevSmoothed.x) * alpha,
      y: prevSmoothed.y + (rawPt.y - prevSmoothed.y) * alpha,
    };
  }

  function snapAngleLine(p1, p2) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) return [p1, p2];
    const ang = Math.atan2(dy, dx);
    // Snap cleanly to every 15-degree increment when within 6.5 degrees
    const step = Math.PI / 12;
    const nearest = Math.round(ang / step) * step;
    if (Math.abs(ang - nearest) < 0.115) {
      return [p1, { x: p1.x + d * Math.cos(nearest), y: p1.y + d * Math.sin(nearest) }];
    }
    return [p1, p2];
  }

  function classifyAndConvert(rawPtsPx, canvasW, canvasH, options) {
    const { tool, color, width, magicFix, straightHighlight, dashed, smoothInk } = options;
    const pts = resamplePoints(rawPtsPx, 2.5);
    const totalLen = pathLength(pts);
    const bbox = getBBox(pts);
    const maxDim = Math.max(bbox.w, bbox.h);
    const start = pts[0];
    const end = pts[pts.length - 1];
    const directDist = dist(start, end);
    const toNorm = (p) => ({ x: p.x / canvasW, y: p.y / canvasH });

    // 1. Highlighter
    if (tool === "highlighter") {
      if (straightHighlight && bbox.w > 24 && bbox.h < Math.max(38, bbox.w * 0.28)) {
        const avgY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        return {
          kind: "highlightLine",
          p1: toNorm({ x: bbox.minX, y: avgY }),
          p2: toNorm({ x: bbox.maxX, y: avgY }),
          color,
          width,
        };
      }
      return { kind: "highlightPath", pts: pts.map(toNorm), color, width };
    }

    // 2. Explicit Arrow Tool
    if (tool === "arrow") {
      if (totalLen < 12) return null;
      const straightness = directDist / Math.max(totalLen, 1);
      if (magicFix && straightness > 0.86) {
        const [sp1, sp2] = snapAngleLine(start, end);
        return { kind: "arrow", p1: toNorm(sp1), p2: toNorm(sp2), color, width, dashed };
      }
      const mid = pts[Math.floor(pts.length / 2)];
      return { kind: "curvedArrow", p1: toNorm(start), ctrl: toNorm(mid), p2: toNorm(end), color, width, dashed };
    }

    // 3. Universal Smart Shape Engine (Smart Pen + Magic Fix ON)
    if (tool === "smartPen" && magicFix && totalLen > 24 && pts.length >= 4) {
      const closeDist = dist(start, end);
      const area = polygonArea(pts);
      const isClosed =
        closeDist < Math.max(42, maxDim * 0.35) &&
        totalLen > Math.max(52, maxDim * 2.05) &&
        bbox.w > 18 &&
        bbox.h > 18 &&
        area > 140;

      if (isClosed) {
        const uPts = resampleCount(pts, 48);
        const hull = convexHull(uPts);
        const hullArea = Math.max(polygonArea(hull), 1);
        const uArea = polygonArea(uPts);
        const uPerim = pathLength(uPts) + dist(uPts[uPts.length - 1], uPts[0]);
        const convexity = uArea / hullArea;
        const circularity = (4 * Math.PI * uArea) / Math.max(uPerim * uPerim, 1);

        const cx = (bbox.minX + bbox.maxX) / 2;
        const cy = (bbox.minY + bbox.maxY) / 2;
        const ell = fitOrientedEllipse(uPts);
        const circ = fitCircleKasa(uPts);
        const polyFit = findBestPolygonCorners(uPts, maxDim);
        const corners = polyFit.corners;
        const polyErr = polyFit.err;
        const ellErr = ell.meanErr;

        // Specific recognizable organic / diagram shapes first:
        // (a) Heart
        if (isHeartShape(uPts, bbox, ellErr)) {
          return {
            kind: "heart",
            x: bbox.minX / canvasW,
            y: bbox.minY / canvasH,
            w: bbox.w / canvasW,
            h: bbox.h / canvasH,
            color,
            width,
            dashed,
            shapeLabel: "Heart",
          };
        }

        // (b) 5-Point Star
        if (convexity < 0.72) {
          const star = fitStar5(uPts, bbox);
          if (star.err < Math.max(maxDim * 0.095, ellErr * 0.85)) {
            return {
              kind: "polygon",
              pts: star.pts.map(toNorm),
              color,
              width,
              dashed,
              shapeLabel: "Star",
            };
          }
        }

        // (c) Cloud / Callout
        if (isCloudShape(uPts, bbox, corners, convexity)) {
          return {
            kind: "cloud",
            x: bbox.minX / canvasW,
            y: bbox.minY / canvasH,
            w: bbox.w / canvasW,
            h: bbox.h / canvasH,
            color,
            width,
            dashed,
            shapeLabel: "Cloud",
          };
        }

        // (d) Triangle (3 corners)
        if (corners.length === 3 && (polyErr <= ellErr * 1.15 || circularity < 0.76)) {
          const tri = refineTriangle(corners);
          return {
            kind: "polygon",
            pts: tri.pts.map(toNorm),
            color,
            width,
            dashed,
            shapeLabel: tri.label,
          };
        }

        // (e) Quadrilaterals (Square, Tilted Square, Rectangle, Diamond, Parallelogram, Trapezoid)
        if (corners.length === 4 && (polyErr <= ellErr * 1.18 || circularity < 0.875)) {
          const q = classifyQuad(corners, bbox, cx, cy);
          if (q.type === "rect") {
            return {
              kind: "rect",
              x: q.x / canvasW,
              y: q.y / canvasH,
              w: q.w / canvasW,
              h: q.h / canvasH,
              color,
              width,
              dashed,
              shapeLabel: q.label,
            };
          }
          return {
            kind: "polygon",
            pts: q.pts.map(toNorm),
            color,
            width,
            dashed,
            shapeLabel: q.label || (q.type === "diamond" ? "Diamond" : "Shape"),
          };
        }

        // (f) 5 Corners: Regular Pentagon vs Circle
        if (corners.length === 5 && polyErr < ellErr * 0.94 && convexity > 0.84) {
          const reg5 = fitRegularPolygon(uPts, 5);
          const finalPts = reg5.err <= polyErr * 1.28 ? reg5.pts : corners;
          return {
            kind: "polygon",
            pts: finalPts.map(toNorm),
            color,
            width,
            dashed,
            shapeLabel: "Pentagon",
          };
        }

        // (g) 6 Corners: Regular Hexagon (Benzene / Cyclohexane Ring!) vs Circle
        if (corners.length === 6 && polyErr < ellErr * 0.95 && convexity > 0.86) {
          const reg6 = fitRegularPolygon(uPts, 6);
          const finalPts = reg6.err <= polyErr * 1.32 ? reg6.pts : corners;
          return {
            kind: "polygon",
            pts: finalPts.map(toNorm),
            color,
            width,
            dashed,
            shapeLabel: "Hexagon",
          };
        }

        // (h) 7–8 Corners: Regular Octagon if sharply faceted vs Circle
        if ((corners.length === 7 || corners.length === 8) && polyErr <= ellErr * 0.96 && convexity > 0.88) {
          const reg8 = fitRegularPolygon(uPts, 8);
          if (reg8.err <= ellErr * 0.96) {
            return {
              kind: "polygon",
              pts: reg8.pts.map(toNorm),
              color,
              width,
              dashed,
              shapeLabel: "Octagon",
            };
          }
        }

        // (i) Circle vs Axis-Aligned or Rotated Ellipse
        const circGood = circ && circ.meanErr <= Math.max(12, circ.r * 0.16);
        const ellGood = ellErr <= Math.max(12, ((ell.rx + ell.ry) / 2) * 0.17);
        if (ellErr <= polyErr * 1.15 || circularity >= 0.86 || circGood || ellGood) {
          const aspect = ell.rx / Math.max(ell.ry, 1);
          if (aspect >= 0.78 && aspect <= 1.28 && circ) {
            return {
              kind: "ellipse",
              cx: circ.cx / canvasW,
              cy: circ.cy / canvasH,
              rx: circ.r / canvasW,
              ry: circ.r / canvasH,
              rot: 0,
              color,
              width,
              dashed,
              shapeLabel: "Circle",
            };
          }
          const rot = Math.abs(ell.rot) < 0.20 || Math.abs(Math.abs(ell.rot) - Math.PI / 2) < 0.20 ? 0 : ell.rot;
          if (rot === 0) {
            const rx = Math.max(6, bbox.w / 2), ry = Math.max(6, bbox.h / 2);
            return {
              kind: "ellipse",
              cx: cx / canvasW,
              cy: cy / canvasH,
              rx: rx / canvasW,
              ry: ry / canvasH,
              rot: 0,
              color,
              width,
              dashed,
              shapeLabel: "Oval",
            };
          }
          return {
            kind: "ellipse",
            cx: ell.cx / canvasW,
            cy: ell.cy / canvasH,
            rx: ell.rx / canvasW,
            ry: ell.ry / canvasH,
            rot,
            color,
            width,
            dashed,
            shapeLabel: "Oval",
          };
        }

        // (j) Crisp N-gon fallback when polygon clearly beat ellipse
        return {
          kind: "polygon",
          pts: corners.map(toNorm),
          color,
          width,
          dashed,
          shapeLabel: "Polygon",
        };
      }

      // Open Strokes:
      // 1. Single-Stroke Arrow (line + attached arrowhead hook)
      const oneArrow = detectSingleStrokeArrow(pts);
      if (oneArrow) {
        const [sp1, sp2] = snapAngleLine(oneArrow.p1, oneArrow.p2);
        return { kind: "arrow", p1: toNorm(sp1), p2: toNorm(sp2), color, width, dashed, shapeLabel: "Arrow" };
      }

      // 2. Straight Line
      const straightness = directDist / Math.max(totalLen, 1);
      if (straightness > 0.90 && directDist > 24) {
        const [sp1, sp2] = snapAngleLine(start, end);
        return { kind: "line", p1: toNorm(sp1), p2: toNorm(sp2), color, width, dashed, shapeLabel: "Line" };
      }

      // 3. Checkmark
      if (pts.length >= 5 && maxDim >= 18 && maxDim <= 220 && end.x > start.x && straightness < 0.87) {
        let maxIdx = 0;
        for (let i = 1; i < pts.length; i++) if (pts[i].y > pts[maxIdx].y) maxIdx = i;
        const frac = maxIdx / (pts.length - 1);
        const elbow = pts[maxIdx];
        if (frac > 0.14 && frac < 0.70 && elbow.x > start.x && end.x > elbow.x && elbow.y - start.y > 7 && elbow.y - end.y > 10) {
          return { kind: "check", p1: toNorm(start), p2: toNorm(elbow), p3: toNorm(end), color, width, shapeLabel: "Check" };
        }
      }

      // 4. Open Circular Arc / Bracket (semi-circles, parentheses, angle arcs)
      const arcFit = fitCircleKasa(pts);
      if (arcFit && arcFit.r >= 18 && arcFit.meanErr < Math.min(8, arcFit.r * 0.085)) {
        const aStart = Math.atan2(start.y - arcFit.cy, start.x - arcFit.cx);
        const midPt = pts[Math.floor(pts.length / 2)];
        const aMid = Math.atan2(midPt.y - arcFit.cy, midPt.x - arcFit.cx);
        const aEnd = Math.atan2(end.y - arcFit.cy, end.x - arcFit.cx);
        const normA = (a) => (a < 0 ? a + Math.PI * 2 : a);
        const s0 = normA(aStart), m0 = normA(aMid), e0 = normA(aEnd);
        const spanCCW = (m0 - s0 + Math.PI * 2) % (Math.PI * 2);
        const fullCCW = (e0 - s0 + Math.PI * 2) % (Math.PI * 2);
        const anticlockwise = spanCCW > fullCCW;
        const sweep = anticlockwise ? (Math.PI * 2 - fullCCW) : fullCCW;
        if (sweep > 1.25 && sweep < 5.3) {
          return {
            kind: "arc",
            cx: arcFit.cx / canvasW,
            cy: arcFit.cy / canvasH,
            rx: arcFit.r / canvasW,
            ry: arcFit.r / canvasH,
            a1: aStart,
            a2: aEnd,
            ccw: anticlockwise,
            color,
            width,
            dashed,
            shapeLabel: "Arc",
          };
        }
      }

      // 5. Crisp 2-Leg V / Angle / Bracket Corner
      if (maxDim >= 42 && pts.length >= 7) {
        const simp = rdp(pts, Math.max(8, maxDim * 0.065));
        if (simp.length === 3) {
          const leg1 = dist(simp[0], simp[1]);
          const leg2 = dist(simp[1], simp[2]);
          const ang = angleBetween(simp[0], simp[1], simp[2]);
          const expLen = leg1 + leg2;
          if (ang > 0.45 && ang < 2.25 && leg1 > 18 && leg2 > 18 && Math.abs(totalLen - expLen) / expLen < 0.075) {
            return {
              kind: "polyline",
              pts: simp.map(toNorm),
              color,
              width,
              dashed,
              shapeLabel: "Angle",
            };
          }
        }
      }
    }

    // 4. Freehand Writing -> Perfect-Freehand tapered polygon ink
    if (pts.length < 2) {
      return { kind: "dot", p: toNorm(start), color, width };
    }
    return {
      kind: smoothInk && global.PerfectFreehand ? "perfectInk" : "freehand",
      pts: pts.map(toNorm),
      color,
      width,
      dashed,
    };
  }

  function strokeSmoothCurve(ctx, ptsPx) {
    if (ptsPx.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(ptsPx[0].x, ptsPx[0].y);
    if (ptsPx.length === 2) {
      ctx.lineTo(ptsPx[1].x, ptsPx[1].y);
    } else {
      for (let i = 1; i < ptsPx.length - 1; i++) {
        const mx = (ptsPx[i].x + ptsPx[i + 1].x) / 2;
        const my = (ptsPx[i].y + ptsPx[i + 1].y) / 2;
        ctx.quadraticCurveTo(ptsPx[i].x, ptsPx[i].y, mx, my);
      }
      ctx.lineTo(ptsPx[ptsPx.length - 1].x, ptsPx[ptsPx.length - 1].y);
    }
    ctx.stroke();
  }

  function renderPerfectFreehand(ctx, ptsPx, color, sizePx) {
    if (!global.PerfectFreehand || ptsPx.length < 2) {
      strokeSmoothCurve(ctx, ptsPx);
      return;
    }
    const input = ptsPx.map((p) => [p.x, p.y]);
    const outline = global.PerfectFreehand.getStroke(input, {
      size: Math.max(2.5, sizePx * 1.65),
      thinning: 0.45,
      smoothing: 0.65,
      streamline: 0.55,
      simulatePressure: true,
      last: true,
    });
    if (!outline.length) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i++) ctx.lineTo(outline[i][0], outline[i][1]);
    ctx.closePath();
    ctx.fill();
  }

  function drawArrowHead(ctx, x1, y1, x2, y2, size) {
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(12, size * 3.2);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - 0.48), y2 - head * Math.sin(ang - 0.48));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang + 0.48), y2 - head * Math.sin(ang + 0.48));
    ctx.stroke();
  }

  function drawHeartPath(ctx, x, y, w, h) {
    const topCurveH = h * 0.30;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + h);
    ctx.bezierCurveTo(x + w * 0.05, y + h * 0.72, x, y + topCurveH * 1.45, x, y + topCurveH);
    ctx.bezierCurveTo(x, y, x + w * 0.48, y, x + w / 2, y + h * 0.26);
    ctx.bezierCurveTo(x + w * 0.52, y, x + w, y, x + w, y + topCurveH);
    ctx.bezierCurveTo(x + w, y + topCurveH * 1.45, x + w * 0.95, y + h * 0.72, x + w / 2, y + h);
    ctx.closePath();
  }

  function drawCloudPath(ctx, x, y, w, h) {
    ctx.beginPath();
    ctx.moveTo(x + w * 0.22, y + h * 0.84);
    ctx.bezierCurveTo(x + w * 0.02, y + h * 0.84, x, y + h * 0.52, x + w * 0.16, y + h * 0.44);
    ctx.bezierCurveTo(x + w * 0.14, y + h * 0.16, x + w * 0.42, y + h * 0.04, x + w * 0.56, y + h * 0.18);
    ctx.bezierCurveTo(x + w * 0.68, y + h * 0.02, x + w * 0.92, y + h * 0.16, x + w * 0.86, y + h * 0.42);
    ctx.bezierCurveTo(x + w, y + h * 0.48, x + w * 0.98, y + h * 0.84, x + w * 0.78, y + h * 0.84);
    ctx.closePath();
  }

  function renderItem(ctx, item, w, h, dprScale = 1) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const lw = (item.width || 3.5) * dprScale;
    if (item.dashed) ctx.setLineDash([10 * dprScale, 8 * dprScale]);

    if (item.kind === "highlightLine" || item.kind === "highlightPath") {
      ctx.setLineDash([]);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = lw;
      if (item.kind === "highlightLine") {
        ctx.beginPath();
        ctx.moveTo(item.p1.x * w, item.p1.y * h);
        ctx.lineTo(item.p2.x * w, item.p2.y * h);
        ctx.stroke();
      } else {
        strokeSmoothCurve(ctx, item.pts.map((p) => ({ x: p.x * w, y: p.y * h })));
      }
      ctx.restore();
      return;
    }

    ctx.strokeStyle = item.color;
    ctx.fillStyle = item.color;
    ctx.lineWidth = lw;

    if (item.kind === "dot") {
      ctx.beginPath();
      ctx.arc(item.p.x * w, item.p.y * h, lw * 0.65, 0, Math.PI * 2);
      ctx.fill();
    } else if (item.kind === "perfectInk") {
      ctx.setLineDash([]);
      renderPerfectFreehand(ctx, item.pts.map((p) => ({ x: p.x * w, y: p.y * h })), item.color, lw);
    } else if (item.kind === "freehand") {
      strokeSmoothCurve(ctx, item.pts.map((p) => ({ x: p.x * w, y: p.y * h })));
    } else if (item.kind === "line") {
      ctx.beginPath();
      ctx.moveTo(item.p1.x * w, item.p1.y * h);
      ctx.lineTo(item.p2.x * w, item.p2.y * h);
      ctx.stroke();
    } else if (item.kind === "polyline") {
      const pxs = item.pts.map((p) => ({ x: p.x * w, y: p.y * h }));
      if (pxs.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(pxs[0].x, pxs[0].y);
        for (let i = 1; i < pxs.length; i++) ctx.lineTo(pxs[i].x, pxs[i].y);
        ctx.stroke();
      }
    } else if (item.kind === "check") {
      ctx.beginPath();
      ctx.moveTo(item.p1.x * w, item.p1.y * h);
      ctx.lineTo(item.p2.x * w, item.p2.y * h);
      ctx.lineTo(item.p3.x * w, item.p3.y * h);
      ctx.stroke();
    } else if (item.kind === "arrow") {
      const x1 = item.p1.x * w, y1 = item.p1.y * h;
      const x2 = item.p2.x * w, y2 = item.p2.y * h;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.setLineDash([]);
      drawArrowHead(ctx, x1, y1, x2, y2, lw);
    } else if (item.kind === "curvedArrow") {
      const x1 = item.p1.x * w, y1 = item.p1.y * h;
      const cx = item.ctrl.x * w, cy = item.ctrl.y * h;
      const x2 = item.p2.x * w, y2 = item.p2.y * h;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(cx, cy, x2, y2); ctx.stroke();
      ctx.setLineDash([]);
      drawArrowHead(ctx, cx, cy, x2, y2, lw);
    } else if (item.kind === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(item.cx * w, item.cy * h, item.rx * w, item.ry * h, item.rot || 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (item.kind === "arc") {
      ctx.beginPath();
      ctx.ellipse(item.cx * w, item.cy * h, item.rx * w, item.ry * h, 0, item.a1, item.a2, Boolean(item.ccw));
      ctx.stroke();
    } else if (item.kind === "rect") {
      const r = Math.min(12 * dprScale, (item.w * w) * 0.14, (item.h * h) * 0.14);
      ctx.beginPath();
      ctx.roundRect(item.x * w, item.y * h, item.w * w, item.h * h, r);
      ctx.stroke();
    } else if (item.kind === "heart") {
      drawHeartPath(ctx, item.x * w, item.y * h, item.w * w, item.h * h);
      ctx.stroke();
    } else if (item.kind === "cloud") {
      drawCloudPath(ctx, item.x * w, item.y * h, item.w * w, item.h * h);
      ctx.stroke();
    } else if (item.kind === "polygon") {
      const ptsPx = item.pts.map((p) => ({ x: p.x * w, y: p.y * h }));
      if (ptsPx.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(ptsPx[0].x, ptsPx[0].y);
        for (let i = 1; i < ptsPx.length; i++) ctx.lineTo(ptsPx[i].x, ptsPx[i].y);
        ctx.closePath();
        ctx.stroke();
      }
    } else if (item.kind === "text") {
      ctx.setLineDash([]);
      const fontSize = (item.normH ? item.normH * h : (item.fontSize || 24) * dprScale);
      const family = item.handwriting ? "'Caveat', cursive" : "'Nunito', sans-serif";
      ctx.font = `700 ${fontSize}px ${family}`;
      const lines = String(item.text || "").split("\n");
      const lineH = fontSize * 1.18;
      if (item.pillBg) {
        let maxW = 0;
        for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l).width);
        const padX = 12 * dprScale, padY = 6 * dprScale;
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 2 * dprScale;
        ctx.beginPath();
        ctx.roundRect(item.x * w - padX, item.y * h - fontSize + 2 * dprScale - padY, maxW + padX * 2, lines.length * lineH + padY * 2, 10 * dprScale);
        ctx.fill();
        ctx.stroke();
      }
      ctx.fillStyle = item.color;
      lines.forEach((l, i) => ctx.fillText(l, item.x * w, item.y * h + i * lineH));
    }
    ctx.restore();
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function pointInPoly(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function hitTestItem(item, px, py, w, h, radius = 16, dprScale = 1, allowInterior = false) {
    const tol = radius + ((item.width || 4) * dprScale) * 0.6;
    if (item.kind === "dot") return Math.hypot(px - item.p.x * w, py - item.p.y * h) <= tol;
    if (item.kind === "line" || item.kind === "arrow" || item.kind === "highlightLine") {
      return distToSegment(px, py, item.p1.x * w, item.p1.y * h, item.p2.x * w, item.p2.y * h) <= tol;
    }
    if (item.kind === "curvedArrow") {
      return (
        distToSegment(px, py, item.p1.x * w, item.p1.y * h, item.ctrl.x * w, item.ctrl.y * h) <= tol ||
        distToSegment(px, py, item.ctrl.x * w, item.ctrl.y * h, item.p2.x * w, item.p2.y * h) <= tol
      );
    }
    if (item.kind === "check") {
      return (
        distToSegment(px, py, item.p1.x * w, item.p1.y * h, item.p2.x * w, item.p2.y * h) <= tol ||
        distToSegment(px, py, item.p2.x * w, item.p2.y * h, item.p3.x * w, item.p3.y * h) <= tol
      );
    }
    if (item.kind === "freehand" || item.kind === "perfectInk" || item.kind === "highlightPath" || item.kind === "polyline") {
      for (let i = 1; i < item.pts.length; i++) {
        if (distToSegment(px, py, item.pts[i - 1].x * w, item.pts[i - 1].y * h, item.pts[i].x * w, item.pts[i].y * h) <= tol) return true;
      }
      return false;
    }
    if (item.kind === "polygon") {
      const pxs = item.pts.map((p) => ({ x: p.x * w, y: p.y * h }));
      for (let i = 0; i < pxs.length; i++) {
        const a = pxs[i], b = pxs[(i + 1) % pxs.length];
        if (distToSegment(px, py, a.x, a.y, b.x, b.y) <= tol) return true;
      }
      return allowInterior ? pointInPoly(px, py, pxs) : false;
    }
    if (item.kind === "ellipse" || item.kind === "arc") {
      const rx = item.rx * w, ry = item.ry * h;
      const rot = -(item.rot || 0);
      const dx = px - item.cx * w, dy = py - item.cy * h;
      const lx = dx * Math.cos(rot) - dy * Math.sin(rot);
      const ly = dx * Math.sin(rot) + dy * Math.cos(rot);
      const norm = Math.hypot(lx / Math.max(rx, 1), ly / Math.max(ry, 1));
      if (allowInterior && item.kind === "ellipse" && norm <= 1.08) return true;
      return Math.abs(norm - 1) * Math.min(rx, ry) <= tol + 6 * dprScale;
    }
    if (item.kind === "rect" || item.kind === "heart" || item.kind === "cloud") {
      const x1 = item.x * w, y1 = item.y * h, x2 = x1 + item.w * w, y2 = y1 + item.h * h;
      if (allowInterior && px >= x1 - tol && px <= x2 + tol && py >= y1 - tol && py <= y2 + tol) return true;
      return (
        distToSegment(px, py, x1, y1, x2, y1) <= tol ||
        distToSegment(px, py, x2, y1, x2, y2) <= tol ||
        distToSegment(px, py, x2, y2, x1, y2) <= tol ||
        distToSegment(px, py, x1, y2, x1, y1) <= tol
      );
    }
    if (item.kind === "text") {
      const fs = item.normH ? item.normH * h : (item.fontSize || 24) * dprScale;
      const lines = String(item.text || "").split("\n");
      const maxLen = Math.max(...lines.map((l) => l.length), 3);
      return px >= item.x * w - 16 * dprScale && px <= item.x * w + maxLen * fs * 0.65 + 24 * dprScale &&
             py >= item.y * h - fs - 14 * dprScale && py <= item.y * h + lines.length * fs * 1.25 + 14 * dprScale;
    }
    return false;
  }

  function translateItem(item, dx, dy) {
    if (!item) return;
    if (item.kind === "dot") { item.p.x += dx; item.p.y += dy; }
    else if (item.kind === "line" || item.kind === "arrow" || item.kind === "highlightLine") {
      item.p1.x += dx; item.p1.y += dy;
      item.p2.x += dx; item.p2.y += dy;
    } else if (item.kind === "curvedArrow") {
      item.p1.x += dx; item.p1.y += dy;
      item.ctrl.x += dx; item.ctrl.y += dy;
      item.p2.x += dx; item.p2.y += dy;
    } else if (item.kind === "check") {
      item.p1.x += dx; item.p1.y += dy;
      item.p2.x += dx; item.p2.y += dy;
      item.p3.x += dx; item.p3.y += dy;
    } else if (item.kind === "freehand" || item.kind === "perfectInk" || item.kind === "highlightPath" || item.kind === "polygon" || item.kind === "polyline") {
      for (const p of item.pts) { p.x += dx; p.y += dy; }
    } else if (item.kind === "ellipse" || item.kind === "arc") {
      item.cx += dx; item.cy += dy;
    } else if (item.kind === "rect" || item.kind === "heart" || item.kind === "cloud" || item.kind === "text") {
      item.x += dx; item.y += dy;
    }
  }

  function getItemBoundsPx(item, w, h, dprScale = 1) {
    const pad = Math.max(8 * dprScale, ((item.width || 4) * dprScale) * 0.6);
    if (item.kind === "dot") return { minX: item.p.x * w - pad, minY: item.p.y * h - pad, maxX: item.p.x * w + pad, maxY: item.p.y * h + pad };
    if (item.kind === "line" || item.kind === "arrow" || item.kind === "highlightLine") {
      return {
        minX: Math.min(item.p1.x, item.p2.x) * w - pad, minY: Math.min(item.p1.y, item.p2.y) * h - pad,
        maxX: Math.max(item.p1.x, item.p2.x) * w + pad, maxY: Math.max(item.p1.y, item.p2.y) * h + pad,
      };
    }
    if (item.kind === "curvedArrow") {
      return {
        minX: Math.min(item.p1.x, item.ctrl.x, item.p2.x) * w - pad, minY: Math.min(item.p1.y, item.ctrl.y, item.p2.y) * h - pad,
        maxX: Math.max(item.p1.x, item.ctrl.x, item.p2.x) * w + pad, maxY: Math.max(item.p1.y, item.ctrl.y, item.p2.y) * h + pad,
      };
    }
    if (item.kind === "check") {
      return {
        minX: Math.min(item.p1.x, item.p2.x, item.p3.x) * w - pad, minY: Math.min(item.p1.y, item.p2.y, item.p3.y) * h - pad,
        maxX: Math.max(item.p1.x, item.p2.x, item.p3.x) * w + pad, maxY: Math.max(item.p1.y, item.p2.y, item.p3.y) * h + pad,
      };
    }
    if (item.kind === "freehand" || item.kind === "perfectInk" || item.kind === "highlightPath" || item.kind === "polygon" || item.kind === "polyline") {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of item.pts) {
        if (p.x * w < minX) minX = p.x * w;
        if (p.y * h < minY) minY = p.y * h;
        if (p.x * w > maxX) maxX = p.x * w;
        if (p.y * h > maxY) maxY = p.y * h;
      }
      return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
    }
    if (item.kind === "ellipse" || item.kind === "arc") {
      const rx = item.rx * w, ry = item.ry * h;
      const rot = item.rot || 0;
      const ex = rot ? Math.hypot(rx * Math.cos(rot), ry * Math.sin(rot)) : rx;
      const ey = rot ? Math.hypot(rx * Math.sin(rot), ry * Math.cos(rot)) : ry;
      return {
        minX: item.cx * w - ex - pad, minY: item.cy * h - ey - pad,
        maxX: item.cx * w + ex + pad, maxY: item.cy * h + ey + pad,
      };
    }
    if (item.kind === "rect" || item.kind === "heart" || item.kind === "cloud") {
      return { minX: item.x * w - pad, minY: item.y * h - pad, maxX: (item.x + item.w) * w + pad, maxY: (item.y + item.h) * h + pad };
    }
    if (item.kind === "text") {
      const fs = item.normH ? item.normH * h : (item.fontSize || 24) * dprScale;
      const lines = String(item.text || "").split("\n");
      const maxLen = Math.max(...lines.map((l) => l.length), 3);
      return {
        minX: item.x * w - 14 * dprScale, minY: item.y * h - fs - 8 * dprScale,
        maxX: item.x * w + maxLen * fs * 0.62 + 16 * dprScale, maxY: item.y * h + lines.length * fs * 1.2 + 8 * dprScale,
      };
    }
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  function scaleItemFromSnapshot(orig, target, ax, ay, sx, sy) {
    if (!orig || !target) return;
    const tx = (v) => ax + (v - ax) * sx;
    const ty = (v) => ay + (v - ay) * sy;
    if (orig.kind === "dot") {
      target.p.x = tx(orig.p.x);
      target.p.y = ty(orig.p.y);
    } else if (orig.kind === "line" || orig.kind === "arrow" || orig.kind === "highlightLine") {
      target.p1.x = tx(orig.p1.x); target.p1.y = ty(orig.p1.y);
      target.p2.x = tx(orig.p2.x); target.p2.y = ty(orig.p2.y);
    } else if (orig.kind === "curvedArrow") {
      target.p1.x = tx(orig.p1.x); target.p1.y = ty(orig.p1.y);
      target.ctrl.x = tx(orig.ctrl.x); target.ctrl.y = ty(orig.ctrl.y);
      target.p2.x = tx(orig.p2.x); target.p2.y = ty(orig.p2.y);
    } else if (orig.kind === "check") {
      target.p1.x = tx(orig.p1.x); target.p1.y = ty(orig.p1.y);
      target.p2.x = tx(orig.p2.x); target.p2.y = ty(orig.p2.y);
      target.p3.x = tx(orig.p3.x); target.p3.y = ty(orig.p3.y);
    } else if (orig.kind === "freehand" || orig.kind === "perfectInk" || orig.kind === "highlightPath" || orig.kind === "polygon" || orig.kind === "polyline") {
      for (let i = 0; i < orig.pts.length; i++) {
        target.pts[i].x = tx(orig.pts[i].x);
        target.pts[i].y = ty(orig.pts[i].y);
      }
    } else if (orig.kind === "ellipse" || orig.kind === "arc") {
      target.cx = tx(orig.cx);
      target.cy = ty(orig.cy);
      target.rx = Math.max(0.01, orig.rx * Math.abs(sx));
      target.ry = Math.max(0.01, orig.ry * Math.abs(sy));
    } else if (orig.kind === "rect" || orig.kind === "heart" || orig.kind === "cloud") {
      const x1 = tx(orig.x), x2 = tx(orig.x + orig.w);
      const y1 = ty(orig.y), y2 = ty(orig.y + orig.h);
      target.x = Math.min(x1, x2);
      target.y = Math.min(y1, y2);
      target.w = Math.max(0.015, Math.abs(x2 - x1));
      target.h = Math.max(0.015, Math.abs(y2 - y1));
    } else if (orig.kind === "text") {
      target.x = tx(orig.x);
      target.y = ty(orig.y);
      const uni = Math.max(0.35, Math.min(4.0, (Math.abs(sx) + Math.abs(sy)) / 2));
      if (orig.normH) target.normH = orig.normH * uni;
      target.fontSize = Math.max(12, Math.round((orig.fontSize || 24) * uni));
    }
  }

  global.PharmaSmartInk = {
    stabilizePoint,
    classifyAndConvert,
    strokeSmoothCurve,
    renderPerfectFreehand,
    renderItem,
    hitTestItem,
    translateItem,
    scaleItemFromSnapshot,
    getItemBoundsPx,
  };
})(window);
