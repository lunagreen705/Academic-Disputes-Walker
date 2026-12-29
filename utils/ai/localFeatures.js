'use strict';

// The offline path performs no network, account or model requests.
const { randomInt } = require('node:crypto');
const LOCATIONS = ['北翼檔案室', '鐘樓地下層', '廢棄觀測站', '舊鐵道月臺', '三號標本庫', '潮汐研究室', '封存圖書塔', '校外氣象棚'];
const PHENOMENA = [
    ['低', '聲學異常', '固定節拍與記錄時間相差一秒', '聲音在無人時重複出現', '保留原始錄音'],
    ['低', '紙面位移', '標記偏離原座標兩毫米', '同一張紀錄紙出現重複頁碼', '勿改寫原件'],
    ['中', '光學異常', '照度在關閉光源後仍上升', '陰影方向與測量值不符', '以雙重儀器複查'],
    ['中', '時間偏移', '校準鐘與備用鐘不同步', '紀錄的末尾時間早於起始時間', '維持觀察，不作推斷'],
    ['中', '磁向異常', '方位讀數緩慢週期偏移', '異常與觀測員位置無關', '更換儀器再測'],
    ['低', '訊號殘響', '通訊停止後仍有三次脈衝', '脈衝排列近似未完成句子', '暫存抄錄'],
    ['中', '溫度異常', '相鄰測點落差持續擴大', '熱源已排除，原因未明', '停止近距離觀測'],
    ['高', '空間錯位', '兩份測繪結果無法重疊', '封閉區域的距離記錄彼此矛盾', '封存報告並提出複核']
];
function localEvent(pick = randomInt) {
    const place = LOCATIONS[pick(LOCATIONS.length)];
    const [level, type, offset, record, note] = PHENOMENA[pick(PHENOMENA.length)];
    return ['〔本機虛構觀測紀錄〕', '事件等級：' + level, '現象類型：' + type, '地點：' + place,
        '異常偏移：' + offset, '紀錄：' + record, '備註：' + note].join('\n');
}
const MAJOR = [
    ['開放、新的可能', '冒進、忽略風險'], ['行動、善用資源', '分心、欠缺準備'],
    ['直覺、沉靜觀察', '資訊不足、需要釐清'], ['滋養、創造', '過度付出、照顧自己'],
    ['秩序、界線', '僵化、過度控制'], ['學習、共同規則', '檢視既有框架'],
    ['選擇、關係、價值', '價值衝突、猶豫'], ['方向、意志', '偏離方向、失衡'],
    ['耐心、內在勇氣', '自我懷疑、耗竭'], ['反思、獨處', '孤立、重新連結'],
    ['轉變、循環', '抗拒改變、延宕'], ['公平、責任', '偏見、缺少資訊'],
    ['暫停、換個視角', '停滯、放不下'], ['結束、更新', '抗拒告別'],
    ['平衡、調和', '失衡、過度'], ['束縛、慣性', '看見選擇、鬆綁'],
    ['重整、意外變動', '避免面對變動'], ['希望、修復', '失望、找回信心'],
    ['模糊、觀察不確定', '釐清疑惑、檢驗假設'], ['清晰、活力', '暫時受阻、期待過高'],
    ['覺察、重新評估', '自我批判、拖延'], ['整合、完成', '未完課題、收尾']
];
const SUIT = { Wands:'行動與創意', Cups:'情感與關係', Swords:'思考與溝通', Pentacles:'資源與實務' };
const RANK = {
    Ace:['起點、機會','起點受阻'], Two:['選擇、協調','兩難、失衡'], Three:['合作、成長','缺乏協調'],
    Four:['穩定、基礎','僵化、需要調整'], Five:['挑戰、變動','處理衝突、重新整理'],
    Six:['分享、過渡','檢視交換、難以前進'], Seven:['評估、堅持','重新檢驗方向'],
    Eight:['進展、練習','節奏混亂、需要休息'], Nine:['積累、接近完成','負荷過重、反思'],
    Ten:['階段收尾、責任','放下負擔、整理成果'], Page:['好奇、學習','準備不足、分心'],
    Knight:['追求、行動','衝動、遲疑'], Queen:['成熟、照顧','界線、失衡'], King:['承擔、掌握','控制過度、重新分工']
};
const ROMAN = ['0','I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII','XIII','XIV','XV','XVI','XVII','XVIII','XIX','XX','XXI'];
function meaning(item) {
    const {card, isReversed} = item;
    const orientation = isReversed ? 1 : 0;
    if (card.suit === 'Major Arcana') {
        return MAJOR[ROMAN.indexOf(card.number)]?.[orientation] || '重新觀察眼前處境';
    }
    return (SUIT[card.suit] || '生活處境') + '：' + (RANK[card.number]?.[orientation] || '回顧目前選擇');
}
function localTarot(spread, cards) {
    if (!Array.isArray(cards) || cards.length < 1 || cards.length > 10 || spread.positions.length !== cards.length) throw Error('牌陣格式異常。');
    const lines = cards.map((item, i) => '• ' + spread.positions[i].position_name + '：' + item.card.name_zh + '（' + (item.isReversed ? '逆位' : '正位') + '）｜' + meaning(item));
    const observations = cards.map((item, i) => '• ' + spread.positions[i].position_name + '：' + meaning(item));
    // Two reflective styles, not purported predictive or AI-generated interpretations.
    return [
        '【本機牌義卡｜娛樂參考】\n' + lines.join('\n') + '\n老師傅說：先看手上能做的事，再談運勢。',
        '【本機反思提示｜非預測】\n' + observations.join('\n') + '\n哪些符合你的實際處境？找出一項你能控制的小行動，再觀察結果。'
    ].map(text => text.slice(0, 1000)).join('---SPLIT---');
}
function localHelp() {
    return '目前是零 API 模式，不會呼叫生成式 AI。可使用 /help 查看音樂、提醒、TRPG、工具與其他指令；想要抽牌可用 /塔羅，或說「晚上好基地」取得本機虛構觀測紀錄。';
}
module.exports = { localEvent, localTarot, localHelp, meaning };
