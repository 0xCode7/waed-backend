// Security headers أساسية لـAPI يرجّع JSON فقط (بديل خفيف عن helmet بدون dependency جديدة).
// HSTS يتضبط على nginx لأنه المسؤول عن TLS.
exports.securityHeaders = (req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Opener-Policy": "same-origin",
  });
  next();
};
