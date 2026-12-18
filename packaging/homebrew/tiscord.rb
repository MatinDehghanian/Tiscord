cask "tiscord" do
  arch arm: "aarch64", intel: "x64"
  version "0.4.0"
  sha256 :no_check # Replace with exact SHA256SUMS value before publishing

  url "https://github.com/MatinDehghanian/Tiscord/releases/download/client-v#{version}/Tiscord_#{version}_#{arch}.dmg"
  name "Tiscord"
  desc "Self-hosted, post-quantum end-to-end encrypted voice and chat"
  homepage "https://github.com/MatinDehghanian/Tiscord"

  app "Tiscord.app"
end
