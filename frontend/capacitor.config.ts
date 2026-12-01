import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.ziyu.studentlearning",
  appName: "子鱼学习中心",
  webDir: "build",
  server: {
    androidScheme: "https"
  }
};

export default config;
