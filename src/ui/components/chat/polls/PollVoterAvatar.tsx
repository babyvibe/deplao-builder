/**
 * Small round picture of a poll voter (Messenger and Telegram poll cards, the Telegram results window); initials when there is no
 * picture or it fails to load. Size and font size come from `className`.
 */
import React from 'react';
import PeerInitials from '@/components/common/avatars/PeerInitials';

/** A voter as shown on poll cards (window/rows/pollPeople resolves names and avatars). */
export interface PollPerson {
  id: string;
  name: string;
  avatar: string;
}

export function PollVoterAvatar({ person, className = 'h-4 w-4 text-[8px]' }: { person: PollPerson; className?: string }) {
  const [broken, setBroken] = React.useState(false);
  return person.avatar && !broken ? (
    <img src={person.avatar} alt="" className={`${className} flex-none rounded-full object-cover ring-1 ring-card`} onError={() => setBroken(true)} />
  ) : (
    <PeerInitials id={person.id} name={person.name} single className={`${className} ring-1 ring-card`} />
  );
}
