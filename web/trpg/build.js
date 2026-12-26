'use strict';

// The Bot and the downloadable file use the same renderer. All runtime JS is local.
const fs = require('node:fs');
const path = require('node:path');

function buildCanvas() {
    const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
    const dist = path.dirname(require.resolve('docx'));
    const license = fs.readFileSync(path.join(dist, '..', 'LICENSE'), 'utf8');
    const docx = fs.readFileSync(path.join(dist, 'index.umd.cjs'), 'utf8');
    const example = JSON.stringify(JSON.parse(read('sample.json'))).replaceAll('<', '\\u003c');
    const source = ['parser.js', 'api.js', 'exporters.js', 'canvas.js'].map(read).join('\n');
    const boot = 'mountCanvas(document.getElementById("app"),parser,api,exporter,' + example + ');';
    const scripts = ['/*\n' + license + '\n*/\n' + docx, source + '\n' + boot];
    if (scripts.some(script => /<\/script/i.test(script))) throw Error('Cannot embed script');
    const bundle = scripts.map(script => '<script>\n' + script + '\n</script>').join('\n');
    return Buffer.from(read('index.html').replace('<!-- BUNDLE -->', () => bundle));
}

if (require.main === module) {
    const directory = path.resolve(__dirname, '../../data/runtime');
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, 'TRPG-Canvas-v1.4.1.html');
    fs.writeFileSync(file, buildCanvas());
    console.log(file);
}

module.exports = { buildCanvas };
