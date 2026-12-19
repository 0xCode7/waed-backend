// درجة التقييم من الأسئلة الموزونة فقط (٠–١٠٠). الأسئلة بدون وزن أو المجاب عنها بـ«لا ينطبق» لا تُحتسب.
// النص لا يدخل في الدرجة. null = لا توجد أسئلة موزونة مجاب عنها.
function normalized(field, value) {
  if (value === undefined || value === null || value === '') return null;
  switch (field.type) {
    case 'boolean': return value === true ? 1 : value === false ? 0 : null;
    case 'rating':
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      const min = Number.isFinite(field.min) ? field.min : (field.type === 'rating' ? 1 : null);
      const max = Number.isFinite(field.max) ? field.max : (field.type === 'rating' ? 5 : null);
      if (min === null || max === null || max <= min) return null;
      return Math.min(1, Math.max(0, (n - min) / (max - min)));
    }
    case 'checklist': {
      const options = (field.options || []).filter(Boolean);
      if (!options.length || !Array.isArray(value)) return null;
      return value.filter((x) => options.includes(x)).length / options.length;
    }
    default: return null;
  }
}

function scoreAnswers(sections = [], answers = []) {
  const byKey = new Map(answers.map((a) => [a.key, a]));
  let total = 0;
  let weights = 0;
  for (const section of sections) {
    for (const field of section.fields || []) {
      const weight = Number(field.weight) || 0;
      const answer = byKey.get(field.key);
      if (weight <= 0 || !answer || answer.na) continue;
      const value = normalized(field, answer.value);
      if (value === null) continue;
      total += weight * value;
      weights += weight;
    }
  }
  return weights ? Math.round((total / weights) * 1000) / 10 : null;
}

module.exports = { scoreAnswers, normalized };
