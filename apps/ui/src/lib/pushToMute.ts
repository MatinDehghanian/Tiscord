// V08: Push-to-Mute controller — mutes while held and restores the exact prior mic muted state on release.

export class PushToMuteController {
  private held = false;
  private wasMutedBefore = false;

  onKeyDown(currentlyMuted: boolean): { nextMuted: boolean; changed: boolean } {
    if (this.held) return { nextMuted: true, changed: false };
    this.held = true;
    this.wasMutedBefore = currentlyMuted;
    return { nextMuted: true, changed: !currentlyMuted };
  }

  onKeyUp(): { nextMuted: boolean; changed: boolean } {
    if (!this.held) return { nextMuted: this.wasMutedBefore, changed: false };
    this.held = false;
    const restore = this.wasMutedBefore;
    return { nextMuted: restore, changed: !restore };
  }
}
