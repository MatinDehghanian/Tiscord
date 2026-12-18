cask "tiscord" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.6"
  sha256 arm:   "REPLACE_WITH_ARM64_SHA256_FROM_SHA256SUMS",
         intel: "REPLACE_WITH_X64_SHA256_FROM_SHA256SUMS"

  url "https://github.com/MatinDehghanian/Tiscord/releases/download/client-v#{version}/Tiscord_#{version}_#{arch}.dmg"
  name "Tiscord"
  desc "Self-hosted, post-quantum end-to-end encrypted voice and chat"
  homepage "https://github.com/MatinDehghanian/Tiscord"

  depends_on macos: ">= :monterey"

  app "Tiscord.app"

  zap trash: [
    "~/Library/Application Support/dev.tiscord.app",
    "~/Library/Caches/dev.tiscord.app",
    "~/Library/Logs/dev.tiscord.app",
    "~/Library/Preferences/dev.tiscord.app.plist",
    "~/Library/WebKit/dev.tiscord.app",
  ]
end
