/** Two or more versions of a bot's menu, only one can stay: each card lists the names customers read. */
import React, { useState } from 'react';
import { Button, ChoiceCard, ChoiceCardGroup, Dialog, DialogBody, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui';
import { menuNames, type BotMenuCommand } from '../../../../../shared/telegram/botMenu';
import { tr } from '../../../../../shared/i18n';

export interface MenuVersion {
  id: string;
  title: string;
  commands: readonly Pick<BotMenuCommand, 'description'>[];
}

export default function BotMenuChoiceDialog({ title, description, versions, onPick, onClose }: {
  title: string;
  description: string;
  versions: MenuVersion[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(versions[0]?.id ?? '');
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }} size="md">
      <DialogHeader>
        <div className="min-w-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        <DialogClose />
      </DialogHeader>
      <DialogBody>
        <ChoiceCardGroup aria-label={title} className="grid-cols-1">
          {versions.map((version) => (
            <ChoiceCard key={version.id} selected={picked === version.id} onSelect={() => setPicked(version.id)}
              title={version.title} description={version.commands.length ? menuNames(version.commands) : tr('Không có mục nào')} />
          ))}
        </ChoiceCardGroup>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>{tr('Huỷ')}</Button>
        <Button onClick={() => onPick(picked)}>{tr('Dùng bản này')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
