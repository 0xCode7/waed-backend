// ترتيب «أول الحاضرين» من أوقات الوصول الموثّقة فقط (arrivedAt يضبطه الخادم لحظة تسجيل الوصول الفردي).
// لا يستخدم معايير فارس الحلقة إطلاقًا. لكل جلسة: ترتيب الطلاب حسب لحظة الوصول.
// الترتيب: عدد مرات الوصول أولًا ↓ ثم متوسط ترتيب الوصول ↑ ثم عدد مرات الوصول الموثّق ↓.

const round1 = (n) => Math.round(n * 10) / 10;

// sessions: [{ id }]، arrivals: [{ session, student, arrivedAt }] (حضور/تأخر فقط)، students: [{ id, name, halaqa }]
function rankFirstAttendees(students, sessions, arrivals) {
  const bySession = new Map(sessions.map((s) => [String(s.id), []]));
  for (const a of arrivals) bySession.get(String(a.session))?.push(a);
  const stats = new Map(students.map((s) => [String(s.id), { firsts: 0, arrivals: 0, positions: [] }]));
  let verifiedSessions = 0;
  for (const list of bySession.values()) {
    if (!list.length) continue;
    verifiedSessions += 1;
    list.sort((a, b) => new Date(a.arrivedAt) - new Date(b.arrivedAt));
    list.forEach((a, index) => {
      const s = stats.get(String(a.student));
      if (!s) return;
      s.arrivals += 1;
      s.positions.push(index + 1);
      // التعادل في نفس الثانية: يُحسب الاثنان أولًا
      if (index === 0 || new Date(a.arrivedAt).getTime() === new Date(list[0].arrivedAt).getTime()) s.firsts += 1;
    });
  }
  const candidates = students.map((student) => {
    const s = stats.get(String(student.id));
    const avgPosition = s.positions.length ? round1(s.positions.reduce((x, y) => x + y, 0) / s.positions.length) : null;
    const reasons = [];
    if (s.arrivals) reasons.push(`وصل أولًا في ${s.firsts} من ${verifiedSessions} جلسة بوصول موثّق`);
    if (avgPosition !== null) reasons.push(`متوسط ترتيب الوصول ${avgPosition} في ${s.arrivals} جلسة`);
    let ineligibleReason = null;
    if (!verifiedSessions) ineligibleReason = 'لا توجد جلسات مكتملة بتسجيل وصول فردي في هذه الفترة';
    else if (!s.arrivals) ineligibleReason = 'لا يوجد له وصول موثّق في هذه الفترة';
    else if (!s.firsts) ineligibleReason = 'لم يصل أولًا في أي جلسة';
    return {
      student, score: s.firsts, breakdown: [], reasons,
      metrics: { firsts: s.firsts, verifiedArrivals: s.arrivals, verifiedSessions, avgPosition },
      eligible: !ineligibleReason, ineligibleReason,
    };
  });
  const keys = (c) => [c.metrics.firsts, -(c.metrics.avgPosition ?? 999), c.metrics.verifiedArrivals];
  const eligible = candidates.filter((c) => c.eligible).sort((a, b) => {
    const ka = keys(a); const kb = keys(b);
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i] - ka[i];
    return String(a.student.name || '').localeCompare(String(b.student.name || ''), 'ar');
  });
  const key = (c) => keys(c).join('|');
  const counts = new Map();
  eligible.forEach((c) => counts.set(key(c), (counts.get(key(c)) || 0) + 1));
  let position = 0; let previous = null;
  eligible.forEach((c, index) => {
    if (key(c) !== previous) position = index + 1;
    previous = key(c);
    c.rank = position; c.tie = counts.get(key(c)) > 1; c.tieBroken = false;
  });
  return { candidates: eligible, ineligible: candidates.filter((c) => !c.eligible), topTie: eligible.length > 1 && eligible[0].tie };
}

module.exports = { rankFirstAttendees };
