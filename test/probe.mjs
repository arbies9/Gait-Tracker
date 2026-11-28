// Look inside a saved video file with ffprobe / ffmpeg: what it is, and whether it decodes cleanly.
import { execFileSync } from 'node:child_process';
export function probe(file) {
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration,format_name', '-of', 'json', file]).toString());
  let errors = '';
  try { errors = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (e) { errors = String(e.stderr || e.message); }
  const sizes = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=width,height', '-of', 'csv=p=0', file]).toString().trim().split('\n');
  const st = info.streams[0];
  const real = errors.split('\n').filter((l) => l.trim() && !/non monotonically increasing dts|Last message repeated/.test(l));
  return { codec: st.codec_name, width: st.width, height: st.height, frames: +st.nb_read_frames, duration: +info.format.duration, format: info.format.format_name, sizes: [...new Set(sizes)], broken: real.length ? real[0] : '' };
}
