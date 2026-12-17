import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Stands in for the packaged app: serves the UI-control endpoints the adapter reads, from the profile the adapter chose.
const userData = process.env.LEGALWORK_ELECTRON_USERDATA;
const token = 'test-token';
const build = JSON.parse(process.env.FAKE_BUILD);
const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) { response.writeHead(401).end(); return; }
    response.setHeader('content-type', 'application/json');
    if (request.url === '/build-info')
        response.end(JSON.stringify({ ok: true, build: { ...build, provenance: 'embedded', legalworkDevMode: false, os: build.platform }, process: { pid: process.pid, userData, executable: process.env.FAKE_EXECUTABLE }, rendererUrl: pathToFileURL(join(process.env.FAKE_RENDERER_ROOT, 'index.html')).href }));
    else if (request.url === '/snapshot')
        response.end(JSON.stringify({ ok: true, route: '/fake' }));
    else response.writeHead(404).end();
});
server.listen(0, '127.0.0.1', () => {
    writeFileSync(join(userData, 'env.json'), JSON.stringify(process.env));
    writeFileSync(join(userData, 'legalwork-ui-control.json'), JSON.stringify({ token, baseUrl: `http://127.0.0.1:${server.address().port}` }));
});
process.on('SIGTERM', () => process.exit(0));
