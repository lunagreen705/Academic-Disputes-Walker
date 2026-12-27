

module.exports = {
  TOKEN: "",
  language: "tw",
  ownerID: ["329999695390965760"], 
  mongodbUri : "",
  spotifyClientId : "",
  spotifyClientSecret : "",
  setupFilePath: './commands/setup.json',
  commandsDir: './commands',  
  embedColor: "#1db954",
  activityName: "i don t want set the world on fire", 
  activityType: "Listening", 
  embedTimeout: 5, 
  errorLog: "", 
  // Public v4 endpoints and their published access strings. No bot secrets here.
  nodes: [
    { name: "trinium", host: "lavalink-v4.triniumhost.com", port: 443, secure: true, password: "free" },
    { name: "cratehost", host: "lavalink-free.cratehost.in", port: 443, secure: true, password: "https://cratehost.in" },
    { name: "vinster", host: "freelavalinkvinster.in", port: 443, secure: true, password: "youshallnotpass" }
  ]
};
