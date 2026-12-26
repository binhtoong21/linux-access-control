// HTTPS :18443 -> server :18000. "/w07/api/..." gets X-Forwarded-For 10.9.0.7: each simulated machine has its own address,
// as in a lab, so the per-IP enrollment limit (10/min) behaves as it would there.
const fs = require('fs'), http = require('http'), https = require('https'), c = __dirname + '/pki/certs/';
https.createServer({ cert: fs.readFileSync(c + 'broker.crt'), key: fs.readFileSync(c + 'broker.key') }, (req, res) => {
  const m = /^\/w(\d+)(\/.*)$/.exec(req.url);
  const up = http.request({ host: '127.0.0.1', port: 18000, method: req.method, path: m ? m[2] : req.url,
    headers: { ...req.headers, 'x-forwarded-for': m ? `10.9.0.${m[1]}` : '127.0.0.1' } },
    (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(18443, '127.0.0.1');
