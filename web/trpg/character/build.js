'use strict';
const fs = require('node:fs');
const path = require('node:path');
const source = path.join(__dirname, '../../../utils/trpgManager');
const read = file => fs.readFileSync(file, 'utf8');
const encode = obj => JSON.stringify(obj).replaceAll('<', '\\u003c');

// Static, allowlisted modules. No runtime file or network imports.
function build(catalog = {}, { online = false, demo = false } = {}) {
    if (online && demo) throw new Error('Choose live or demo mode');
    const aliases = {
        '../../../utils/trpgManager/coc/rules':'./coc/rules',
        './investigator':'../../../utils/trpgManager/investigator',
        '../../web/trpg/character/file':'./file'
    };
    const modules = [
        ['./roll', path.join(source, 'roll.js')],
        ['./coc/rules', path.join(source, 'coc/rules.js')],
        ['../../../utils/trpgManager/investigator', path.join(source, 'investigator.js')],
        ['./guide', path.join(__dirname, 'guide.js')],
        ['./inventory', path.join(__dirname, 'inventory.js')],
        ['./file', path.join(__dirname, 'file.js')],
        ['./merge', path.join(__dirname, 'merge.js')]
    ];
    if (demo) modules.push(['./demoStore',path.join(source,'investigatorStore.js')]);
    const code = [
        "const modules = Object.create(null);",
        "const aliases = "+encode(aliases)+";",
        "modules['node:crypto'] = { randomUUID: () => crypto.randomUUID() };",
        ...['occupations', 'skills'].map(n => "modules['./" + n + ".json']=" +
            encode(JSON.parse(read(path.join(source,'coc',n+'.json')))) + ';'),
        ...['paths','kit'].map(n => "modules['./" + n + ".json']=" +
            encode(JSON.parse(read(path.join(__dirname,n+'.json')))) + ';'),
        'const catalog = ' + encode(catalog) + ';',
        ...modules.map(([id,filename]) => "modules[" + encode(id) +
            "] = ((module, require)=>{\n" + read(filename) +
            "\nreturn module.exports;})({exports:{}},key=>modules[aliases[key]??key]);"),
        'const networkMode = '+encode(online?'live':demo?'demo':'offline')+';',
        ...['editor.js','wizard.js','equipment.js','archive.js',...(demo?['practice.js']:[]),
            ...(online||demo?['sync.js']:[])].map(name=>read(path.join(__dirname,name)))
    ].join('\n');
    if (/<\/script/i.test(code)) throw Error('拒絕嵌入未轉義的結束標籤');
    let page = read(path.join(__dirname, 'index.html'));
    if (online) page=page.replace("connect-src 'none'", "connect-src 'self'");
    return page.replace('<!-- STUDIO -->', () => read(path.join(__dirname, 'studio.css'))).replace('<!-- BUNDLE -->', () => '<script>\n' + code + '\n</script>');
}
if (require.main === module) {
    const out = path.resolve(process.argv[2] || 'data/runtime/COC-character.html');
    const args = process.argv.slice(3);
    const directory = args.find(arg=>arg!=='--demo');
    const extra = {};
    if (directory) {
        for (const key of ['occupations','skills','weapons','armor','vehicles','insanity','wealth-bands']) {
            extra[key] = JSON.parse(read(path.join(directory,key+'.json')));
        }
    }
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.writeFileSync(out,build(extra,{demo:args.includes('--demo')}));
}
module.exports = { build };
