// What the relay needs on Railway: one service, one volume, two domains. docs/SELF_HOSTING.md has
// the steps. Change the name below, then run `railway config plan` in relay/ and read what it says.
import { defineRailway, preserve, project, service, volume } from "railway/iac";

const domain = "connect.example.com";

export default defineRailway(() => {
  const data = volume("relay-data", { sizeMB: 512 });
  const relay = service("relay", {
    build: { builder: "DOCKERFILE", dockerfilePath: "relay/Dockerfile", watchPatterns: ["relay/**", "wire/**", "tools/platforms/sysroot.sh", "package.lock"] },
    healthcheck: "/-relay/health",
    healthcheckTimeout: 60,
    // Two relays would each know only some of the machines.
    replicas: 1,
    domains: [{ domain, port: 8080 }, { domain: `*.${domain}`, port: 8080 }],
    volumeMounts: { "/data": data },
    env: {
      PORT: "8080",
      RELAY_DOMAIN: domain,
      // Set these by hand in Railway; the file never holds their values.
      RELAY_KEY: preserve(),
      // To sign in with Railway instead, replace the line above with these three.
      // RELAY_SIGNIN_ID: preserve(),
      // RELAY_SIGNIN_SECRET: preserve(),
      // RELAY_SETUP_CODE: preserve(),
    },
  });
  return project("homeport", { resources: [relay, data] });
});
