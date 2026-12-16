import type { VoiceMember } from "./api";

const maxRooms = 3;
const maxAvatars = 5;

export function groupVoicePreview(roster: VoiceMember[]) {
  const rooms = new Map<string, { id: string; people: VoiceMember[]; count: number }>();
  for (const person of roster) {
    const id = person.channel_id;
    let room = rooms.get(id);
    if (!room) {
      room = { id, people: [], count: 0 };
      rooms.set(id, room);
    }
    room.count++;
    if (room.people.length < maxAvatars) room.people.push(person);
  }
  const visible = [...rooms.values()]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, maxRooms);
  return { visible, hidden: rooms.size - visible.length };
}
