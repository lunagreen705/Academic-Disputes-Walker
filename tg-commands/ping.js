module.exports = {
  name: '/ping',
  description: '測試 Bot 是否在線',
  pattern: /^\/ping$/,

  execute({ bot, msg }) {
    return bot.sendMessage(msg.chat.id, 'Bot 運作正常');
  }
};