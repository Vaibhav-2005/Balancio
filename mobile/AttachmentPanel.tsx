import React, { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { ACCEPTED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, type Attachment } from '@balancio/shared';
import { request } from './src/api';
import { colors } from './src/theme';

const mimeByExtension: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

export function AttachmentPanel({ token, ledgerId, transactionId, canWrite }: { token: string; ledgerId: string; transactionId: string; canWrite: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [items, setItems] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const path = `/ledgers/${ledgerId}/transactions/${transactionId}/attachments`;
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (error) { Alert.alert('Attachment', error instanceof Error ? error.message : 'Request failed'); } finally { setBusy(false); } };
  const reload = async () => setItems(await request<Attachment[]>(path, token));
  const toggle = () => run(async () => { if (expanded) setExpanded(false); else { await reload(); setExpanded(true); } });
  const upload = () => run(async () => {
    const picked = await DocumentPicker.getDocumentAsync({ type: [...ACCEPTED_ATTACHMENT_TYPES], copyToCacheDirectory: true });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    if (asset.size && asset.size > MAX_ATTACHMENT_BYTES) throw new Error('File exceeds 10 MB limit');
    const extension = asset.name.split('.').pop()?.toLowerCase() || '';
    const contentType = asset.mimeType && ACCEPTED_ATTACHMENT_TYPES.includes(asset.mimeType as typeof ACCEPTED_ATTACHMENT_TYPES[number])
      ? asset.mimeType : mimeByExtension[extension];
    if (!contentType) throw new Error('Unsupported file type');
    const form = new FormData();
    form.append('file', { uri: asset.uri, name: asset.name, type: contentType } as any);
    await request<Attachment>(path, token, 'POST', form);
    await reload();
  });
  const open = (item: Attachment) => run(async () => {
    const { url } = await request<{ url: string }>(`${path}/${item.id}/url`, token);
    await Linking.openURL(url);
  });
  const remove = (item: Attachment) => Alert.alert('Delete attachment?', item.fileName, [
    { text: 'Cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => run(async () => { await request(`${path}/${item.id}`, token, 'DELETE'); await reload(); }) }
  ]);
  return <View style={s.panel}><Pressable disabled={busy} onPress={toggle}><Text style={s.link}>{expanded ? 'Hide files' : '📎 Attachments'}</Text></Pressable>
    {expanded && <View style={s.list}>{items.map(item => <View style={s.item} key={item.id}><Text>{item.contentType.startsWith('image/') ? '🖼️' : '📄'}</Text><Pressable style={s.name} onPress={() => open(item)}><Text numberOfLines={1} style={s.link}>{item.fileName}</Text></Pressable>{canWrite && <Pressable onPress={() => remove(item)}><Text style={s.delete}>Delete</Text></Pressable>}</View>)}
      {!items.length && <Text style={s.empty}>No files attached.</Text>}
      {canWrite && <Pressable disabled={busy} onPress={upload}><Text style={s.link}>＋ Upload image or file (max 10 MB)</Text></Pressable>}
    </View>}</View>;
}

const s = StyleSheet.create({
  panel: { width: '100%', paddingTop: 7 },
  list: { paddingTop: 8, gap: 11 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surfaceAlt, borderRadius: 8, padding: 8 },
  name: { flex: 1 },
  link: { color: colors.teal, fontSize: 12, fontWeight: '700' },
  delete: { color: colors.red, fontSize: 12, fontWeight: '700' },
  empty: { color: colors.muted, fontSize: 12 }
});
