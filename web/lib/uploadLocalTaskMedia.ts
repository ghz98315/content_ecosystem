import { authenticatedFetch } from './authenticatedFetch';
import { prepareMediaUpload } from './prepareMediaUpload';
import { supabase } from './supabase';

export async function uploadLocalTaskMedia(taskId: string, file: File, title: string, progress: (value: string) => void) {
  const { data: stage, error } = await supabase.from('stages').select('id').eq('task_id', taskId).eq('kind', 'ingest').single();
  if (error || !stage) throw new Error('读取上传节点失败');
  const prepared = await prepareMediaUpload(file, 'manual', progress);
  const mime = prepared.type || (/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(prepared.name) ? 'audio/mpeg' : 'video/mp4');
  progress('正在上传本地媒体，请勿关闭页面…');
  const body = { taskId, stageId: stage.id, name: prepared.name, mime, size: prepared.size };
  const response = await authenticatedFetch('/api/manual-upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const upload = await response.json();
  if (!response.ok) throw new Error(upload.error || '准备上传失败');
  const result = await supabase.storage.from('artifacts').uploadToSignedUrl(upload.path, upload.token, prepared, { contentType: mime });
  if (result.error) throw result.error;
  const saved = await authenticatedFetch('/api/manual-upload', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, path: upload.path, title }),
  });
  const payload = await saved.json();
  if (!saved.ok) throw new Error(payload.error || '确认上传失败');
  progress('上传完成，正在启动逐字稿提取…');
}
