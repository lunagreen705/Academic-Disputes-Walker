//commands/normal/help.js
const { EmbedBuilder, ApplicationCommandOptionType } = require('discord.js');
const fs = require('fs');
const path = require('path');
const config = require("../../config.js");
const musicIcons = require('../../UI/icons/musicicons.js');

// 遞迴抓指令 + 附上分類（來源資料夾）
function getCategorizedCommands(dir, category = "") {
  let results = {};

  const list = fs.readdirSync(dir);
  for (const file of list) {
    const fullPath = path.join(dir, file);
    const stat = fs.statSync(fullPath);

    if (stat && stat.isDirectory()) {
      const subCategory = file;
      const subResults = getCategorizedCommands(fullPath, subCategory);
      for (const key in subResults) {
        results[key] = (results[key] || []).concat(subResults[key]);
      }
    } else if (file.endsWith('.js')) {
      try {
        const command = require(fullPath);
        if (!command.name) continue;

        const cmdLine = `\`/${command.name}\` - ${command.description || "（無描述）"}`;
        const catKey = category || "其他";

        if (!results[catKey]) results[catKey] = [];
        results[catKey].push(cmdLine);
      } catch (err) {
        console.warn(`⚠️ 無法載入指令：${fullPath}`);
      }
    }
  }

  return results;
}

module.exports = {
  name: "help",
  description: "取得機器人相關幫助",
  permissions: "0x0000000000000800",
  options: [{
    name: "keyword", description: "搜尋指令名稱、說明或分類", type: ApplicationCommandOptionType.String,
    required: false, max_length: 64
  }],

  run: async (client, interaction, lang) => {
    try {
      const botName = client.user.username;
      const commandsRoot = path.join(__dirname, "../");

      const all = getCategorizedCommands(commandsRoot);
      const keyword = (interaction.options?.getString("keyword") || "").normalize("NFKC").trim().toLowerCase();
      const categorized = {};
      for (const [category, list] of Object.entries(all)) {
        const matches = keyword ? list.filter(line => (category + " " + line).normalize("NFKC").toLowerCase().includes(keyword)) : list;
        if (matches.length) categorized[category] = matches;
      }
      const totalCommands = Object.values(all).reduce((sum, cmds) => sum + cmds.length, 0);
      if (!Object.keys(categorized).length) return interaction.reply({
        content: "找不到符合的指令，可輸入 /help 查看全部功能。", ephemeral: true,
        allowedMentions: { parse: [] }
      });

      const totalServers = client.guilds.cache.size;
      const totalUsers = client.guilds.cache.reduce((acc, guild) => acc + guild.memberCount, 0);

      const uptime = process.uptime();
      const days = Math.floor(uptime / (3600 * 24));
      const hours = Math.floor((uptime % (3600 * 24)) / 3600);
      const minutes = Math.floor((uptime % 3600) / 60);
      const seconds = Math.floor(uptime % 60);
      const uptimeString = `${days}d ${hours}h ${minutes}m ${seconds}s`;

      const ping = client.ws.ping;

      const embed = new EmbedBuilder()
        .setColor(config.embedColor || "#7289DA")
        .setTitle(lang.help.embed.title.replace("{botName}", botName))
        .setAuthor({
          name: lang.help.embed.author,
          iconURL: musicIcons.alertIcon,
        })
        .setThumbnail(client.user.displayAvatarURL({ dynamic: true }))
        .setDescription(lang.help.embed.description
          .replace("{botName}", botName)
          .replace("{totalCommands}", totalCommands)
          .replace("{totalServers}", totalServers)
          .replace("{totalUsers}", totalUsers)
          .replace("{uptimeString}", uptimeString)
          .replace("{ping}", ping) + (keyword ? "\n\n搜尋結果（僅本人可見）" :
            "\n\n**零 API 快捷入口**：`/筆記`・`/工具`・`/workflow`・`/poll`")
        )
        .setFooter({ text: '📄 行走的學術糾紛' })
        .setTimestamp();

      // Split long categories to meet Discord's 1024-character field budget.
      let used = embed.data.description.length + (embed.data.title?.length || 0) + (embed.data.author?.name?.length || 0) + (embed.data.footer?.text?.length || 0);
      outer: for (const [category, commands] of Object.entries(categorized)) {
        let part = [], number = 1;
        const flush = () => {
          if (!part.length) return true;
          const name = `📁 ${category}${number > 1 ? " " + number : ""}`;
          const value = part.join('\n');
          if ((embed.data.fields?.length || 0) >= 24 || used + name.length + value.length > 5700) return false;
          embed.addFields({name,value}); used += name.length + value.length;
          part = []; number++; return true;
        };
        for (const line of commands) {
          const text = line.slice(0, 1000);
          if (part.join('\n').length + text.length + 1 > 1024 && !flush()) break outer;
          part.push(text);
        }
        if (!flush()) break;
      }
      return interaction.reply({ embeds: [embed], ephemeral: Boolean(keyword), allowedMentions: {parse: []} });

    } catch (e) {
      console.error("❌ /help 錯誤：", e);
      return interaction.reply({
        content: lang.help.embed.error,
        ephemeral: true,
      });
    }
  },
};
