/**
 * [INPUT]: 无外部依赖；solids 由 main 注入(station.solids + 冰山圆柱)
 * [OUTPUT]: 对外提供 pushOut(p, solids, pad) —— 把一个点推出所有实体，原地修改 p
 * [POS]: camera 的碰撞几何，fly 与 walk 共用。实体只有两种：竖直圆柱 { kind:'circle', x, z, r, top? } 与绕 y 旋转的盒
 *        { kind:'box', x, z, yaw, x0, x1, z0, z1, top? }；top 为高度上限，飞过顶就不挡(冰山、屋顶)
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

export function pushOut(p, solids, pad = 0) {
  for (const s of solids) {
    if (s.top !== undefined && p.y > s.top + pad) continue;
    if (s.kind === 'circle') {
      const dx = p.x - s.x, dz = p.z - s.z, d = Math.hypot(dx, dz), r = s.r + pad;
      if (d < r) { p.x = s.x + dx / (d || 1) * r; p.z = s.z + dz / (d || 1) * r; }
      continue;
    }
    // 旋转盒：转进局部坐标，推向最近的一面，再转回来
    const c = Math.cos(s.yaw), sn = Math.sin(s.yaw), dx = p.x - s.x, dz = p.z - s.z;
    let lx = dx * c - dz * sn, lz = dx * sn + dz * c;
    const x0 = s.x0 - pad, x1 = s.x1 + pad, z0 = s.z0 - pad, z1 = s.z1 + pad;
    if (lx <= x0 || lx >= x1 || lz <= z0 || lz >= z1) continue;
    const push = [lx - x0, x1 - lx, lz - z0, z1 - lz], m = Math.min(...push);
    if (m === push[0]) lx = x0; else if (m === push[1]) lx = x1; else if (m === push[2]) lz = z0; else lz = z1;
    p.x = s.x + lx * c + lz * sn; p.z = s.z - lx * sn + lz * c;
  }
  return p;
}
