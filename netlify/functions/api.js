const { Readable } = require('stream');
const handle = require('../../server.js');
exports.handler = async (event) => {
  const qs = event.rawQuery ? '?' + event.rawQuery : '';
  const req = Readable.from(event.body ? [Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8')] : []);
  let ep = event.path.replace('/.netlify/functions/api','/api'); req.url = ep + qs; req.method = event.httpMethod; req.headers = event.headers || {};
  return new Promise((resolve) => {
    const chunks = []; let status = 200, headers = {};
    const res = { writeHead(c,h){status=c;headers=h||{};}, end(b){ if(b) chunks.push(Buffer.isBuffer(b)?b:Buffer.from(b));
      const buf = Buffer.concat(chunks); const isText = /text|json/.test(headers['Content-Type']||'');
      resolve({statusCode:status, headers, body: isText?buf.toString('utf8'):buf.toString('base64'), isBase64Encoded:!isText}); } };
    handle(req, res);
  });
};
