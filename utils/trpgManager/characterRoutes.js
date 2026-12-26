'use strict';

const { AccessError } = require('./characterAuth');
const { CardError } = require('./investigator');
const { CardConflict } = require('./investigatorStore');
const SESSION = '__Host-coc-session';
const PKCE = '__Host-coc-pkce';
const opts = { httpOnly:true, secure:true, path:'/', sameSite:'strict' };
const browserOpts = { ...opts, sameSite:'lax' };

function cookie(req,name) {
    const part = (req.get('Cookie') || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
    return part?.slice(name.length+1);
}
function privatePage(res) {
    res.set({ 'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer',
        'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'" });
}
async function establish(req,res,service,login) {
    await service.remove(cookie(req,SESSION));
    res.cookie(SESSION,login.token,{ ...opts,maxAge:login.ttl });
}
function registerCharacterRoutes(app,origin,current) {
    const json = require('express').json({ limit:'1mb', strict:true, inflate:false });
    const methods = new Set(['login','session','logout','list','read','save','select']);
    const route = '/api/trpg/v1/character/:action';
    app.post(route, (req,res,next)=>{
        privatePage(res);
        if (!methods.has(req.params.action)) return res.sendStatus(404);
        if (req.get('Origin')!==origin || req.get('X-TRPG-Editor')!=='1' || !req.is('application/json')) {
            return res.status(403).json({ error:'請從本站調查員手冊連線。' });
        }
        json(req,res,err=>{
            if (err) return res.status(err.status===413?413:400).json({ error:'資料過大或格式有誤。' });
            if (!req.body || Array.isArray(req.body)) return res.status(400).json({ error:'缺少資料。' });
            next();
        });
    }, async (req,res)=>{
        try {
            const service=current();
            if (!service) throw new AccessError(503,'尚未連接角色資料庫，可先使用本機功能。');
            const action=req.params.action;
            if (action==='login') {
                const login=await service.start(req.body);
                if (login.authorize) {
                    res.cookie(PKCE,login.verifier,{ ...browserOpts,maxAge:login.ttl });
                    return res.json({ authorize:login.authorize });
                }
                await establish(req,res,service,login);
                return res.json(login.info);
            }
            const data=await service.dispatch(cookie(req,SESSION),action,req.body);
            if (action==='logout') res.clearCookie(SESSION,opts);
            return res.json(data);
        } catch(e) {
            if (e instanceof AccessError) return res.status(e.status).json({error:e.message});
            if (e instanceof CardError) return res.status(e instanceof CardConflict?409:422).json({error:e.message});
            return res.status(503).json({error:'連線暫時失敗，請先核對伺服器版本後再試。'});
        }
    });
    app.get('/trpg/character/callback', async (req,res)=>{
        privatePage(res);
        res.clearCookie(PKCE,browserOpts);
        const service=current();
        let result='failed';
        try {
            const login=await service.callback(req.query,cookie(req,PKCE));
            await establish(req,res,service,login);
            result='connected';
        } catch (e) {
            if (e instanceof AccessError && e.status===403) result='mismatch';
        }
        res.redirect(303,'/trpg/character/#'+result);
    });
}
module.exports = { registerCharacterRoutes };
