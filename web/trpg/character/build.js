'use strict';
const fs = require('node:fs');
const path = require('node:path');
const source = path.join(__dirname, '../../../utils/trpgManager');
const read = file => fs.readFileSync(file, 'utf8');
const encode = obj => JSON.stringify(obj).replaceAll('<', '\\u003c');

// Static, allowlisted modules. No runtime file or network imports.
function build(catalog = {}) {
    const modules = [
        ['./roll', path.join(source, 'roll.js')],
        ['./coc/rules', path.join(source, 'coc/rules.js')],
        ['../../../utils/trpgManager/investigator', path.join(source, 'investigator.js')],
        ['./guide', path.join(__dirname, 'guide.js')],
        ['./inventory', path.join(__dirname, 'inventory.js')],
        ['./file', path.join(__dirname, 'file.js')]
    ];
    const code = [
        "const modules = Object.create(null);",
        "modules['node:crypto'] = { randomUUID: () => crypto.randomUUID() };",
        ...['occupations', 'skills'].map(n => "modules['./" + n + ".json']=" +
            encode(JSON.parse(read(path.join(source,'coc',n+'.json')))) + ';'),
        ...['paths','kit'].map(n => "modules['./" + n + ".json']=" +
            encode(JSON.parse(read(path.join(__dirname,n+'.json')))) + ';'),
        'const catalog = ' + encode(catalog) + ';',
        ...modules.map(([id,filename]) => "modules[" + encode(id) +
            "] = ((module, require)=>{\n" + read(filename) +
            "\nreturn module.exports;})({exports:{}},key=>modules[key==='../../../utils/trpgManager/coc/rules'?'./coc/rules':key]);"),
        ...['editor.js','wizard.js','equipment.js','archive.js'].map(name=>read(path.join(__dirname,name)))
    ].join('\n');
    if (/<\/script/i.test(code)) throw Error('拒絕嵌入未轉義的結束標籤');
    return read(path.join(__dirname, 'index.html')).replace('<!-- STUDIO -->', () => read(path.join(__dirname, 'studio.css'))).replace('<!-- BUNDLE -->', () => '<script>\n' + code + '\n</script>');
}
if (require.main === module) {
    const out = path.resolve(process.argv[2] || 'data/runtime/COC-character.html');
    const directory = process.argv[3];
    const extra = {};
    if (directory) {
        for (const key of ['occupations','skills','weapons','armor','vehicles','insanity','wealth-bands']) {
            extra[key] = JSON.parse(read(path.join(directory,key+'.json')));
        }
    }
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.writeFileSync(out,build(extra));
}
module.exports = { build };
