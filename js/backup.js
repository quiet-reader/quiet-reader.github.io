import {getAll,putMany,put} from './db.js';
import {mergeArchiveRecords} from './archive-identity.js';
import {freshBook,state} from './state.js';
import {refresh,openBook} from './library.js';
import {renderGallery,importGalleryFiles} from './galleries.js';
import {importEPUB} from './epub.js';
import {importPDF} from './pdf.js';
import {importTextBook} from './editor.js';
import {applyTheme} from './themes.js';
import {$,esc,download,toast,modal,closeModal,dataURL,uid} from './utils.js';

const ARCHIVE_FORMAT='QuietReaderArchive';
const ARCHIVE_VERSION=1;
const LEGACY_FORMAT='QuietBookBackup';
const encoder=new TextEncoder();

function clone(value){return structuredClone(value)}
function bytesToBase64(bytes){
 let binary='';
 const chunkSize=0x8000;
 for(let i=0;i<bytes.length;i+=chunkSize)binary+=String.fromCharCode(...bytes.subarray(i,i+chunkSize));
 return btoa(binary);
}
function base64ToBytes(value){
 const binary=atob(value),bytes=new Uint8Array(binary.length);
 for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
 return bytes;
}
async function sha256(bytes){
 if(!globalThis.crypto?.subtle)throw new Error('SHA-256 requires a secure browser context (HTTPS or localhost).');
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
function extensionFor(mime){
 return ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif','image/svg+xml':'svg'})[mime]||'bin';
}
async function externalizeItem(item,archive,records,nextAsset){
 const copy=clone(item);
 const addAsset=async dataUrl=>{
  const match=/^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if(!match)throw new Error('An embedded image has an invalid data URL.');
  const mime=match[1]||'application/octet-stream';
  const bytes=match[2]?base64ToBytes(match[3]):encoder.encode(decodeURIComponent(match[3]));
  const path='assets/'+String(nextAsset.value++).padStart(6,'0')+'.'+extensionFor(mime);
  archive.file(path,bytes,{binary:true});
  records.push({path,size:bytes.byteLength,sha256:await sha256(bytes),mediaType:mime,role:'image'});
  return {__quietReaderAsset:path,mime};
 };
 if(typeof copy.cover==='string'&&copy.cover.startsWith('data:image/'))copy.cover=await addAsset(copy.cover);
 for(const chapter of copy.chapters||[]){
  for(const image of chapter.images||[]){
   if(typeof image.data==='string'&&image.data.startsWith('data:image/'))image.data=await addAsset(image.data);
  }
 }
 for(const image of copy.gallery?.images||[]){
  if(typeof image.data==='string'&&image.data.startsWith('data:image/'))image.data=await addAsset(image.data);
 }
 return copy;
}
async function writeJson(archive,records,path,value,role){
 const content=JSON.stringify(value,null,2),bytes=encoder.encode(content);
 archive.file(path,content);
 records.push({path,size:bytes.byteLength,sha256:await sha256(bytes),mediaType:'application/json',role});
}
function checksumText(entries){
 return entries.map(entry=>entry.sha256+'  '+entry.path).join('\n')+'\n';
}
async function buildArchive(selected){
 if(!window.JSZip)throw new Error('The ZIP library did not load. Check your connection and retry.');
 const items=await getAll(),books=items.filter(item=>item.kind==='book'),pastes=items.filter(item=>item.kind==='paste'),archives=selected.archives===false?[]:items.filter(item=>item.kind==='archive');
 const archive=new JSZip(),records=[],nextAsset={value:1},bookRefs=[],pasteRefs=[],archiveRefs=[];
 for(let i=0;i<books.length;i++){
  const book=books[i];
  if(!selected.novels&&!selected.marks&&!selected.progress)continue;
  let copy=selected.novels?await externalizeItem(book,archive,records,nextAsset):{id:book.id,kind:'book',source:book.source,title:book.title,author:book.author};
  if(selected.novels&&!selected.marks){delete copy.bookmarks;delete copy.highlights}
  else if(selected.marks){copy.bookmarks=clone(book.bookmarks||[]);copy.highlights=clone(book.highlights||[])}
  if(selected.novels&&!selected.progress)delete copy.progress;
  else if(selected.progress&&book.progress)copy.progress=clone(book.progress);
  if(selected.progress&&book.readingHistory)copy.readingHistory=clone(book.readingHistory.slice(-10));
  const path='books/book-'+String(i+1).padStart(6,'0')+'.json';
  await writeJson(archive,records,path,copy,'book');
  bookRefs.push({id:book.id,path});
 }
 if(selected.pastes){
  for(let i=0;i<pastes.length;i++){
   const path='pastes/paste-'+String(i+1).padStart(6,'0')+'.json';
   await writeJson(archive,records,path,pastes[i],'paste');
   pasteRefs.push({id:pastes[i].id,path});
  }
 }
 if(selected.archives!==false){
  for(let i=0;i<archives.length;i++){
   const path='archives/archive-'+String(i+1).padStart(6,'0')+'.json';
   await writeJson(archive,records,path,archives[i],'archive');
   archiveRefs.push({id:archives[i].id,path});
  }
 }
 const preferences=selected.appearance||selected.archives!==false?{
  ...(selected.appearance?{tagColors:localStorage.getItem('qrTagColors'),libraryView:localStorage.getItem('qrLibraryView'),librarySort:localStorage.getItem('qrLibrarySort'),autoReadHighlight:localStorage.getItem('qrAutoReadHighlight')}:{}),
  ...(selected.archives!==false?{archiveSettings:localStorage.getItem('qrArchiveSettings')}: {})
 }:undefined;
 const library={
  schemaVersion:1,
  createdAt:new Date().toISOString(),
  books:bookRefs,
  pastes:pasteRefs,
  archives:archiveRefs,
  sections:selected,
  theme:selected.appearance?(localStorage.getItem('qbtheme')||'default'):undefined,
  preferences
 };
 await writeJson(archive,records,'library.json',library,'library-index');
 const deviceId=localStorage.getItem('qrDeviceId')||'device-'+Date.now().toString(36);
 const deviceName=localStorage.getItem('qrDeviceName')||'My device';
 let installationStartedAt=Number(localStorage.getItem('qrInstallationStartedAt')||0);if(!installationStartedAt){installationStartedAt=Date.now();localStorage.setItem('qrInstallationStartedAt',String(installationStartedAt))}
 let backupHistory=[];try{const saved=JSON.parse(localStorage.getItem('qrBackupHistory')||'[]');if(Array.isArray(saved))backupHistory=saved.slice(0,50)}catch{}
 const manifest={
  format:ARCHIVE_FORMAT,
  archiveVersion:ARCHIVE_VERSION,
  createdAt:library.createdAt,
  encoding:'UTF-8',
  checksumAlgorithm:'SHA-256',
  libraryIndex:'library.json',
  origin:{deviceId,deviceName,application:'Quiet Reader',applicationVersion:document.querySelector('[data-app-version]')?.textContent||'unknown',platform:navigator.platform||'unknown',sessionStartedAt:Date.now(),installationStartedAt},
  backupHistory,
  counts:{books:bookRefs.length,pastes:pasteRefs.length,archives:archiveRefs.length,images:records.filter(entry=>entry.role==='image').length},
  files:records
 };
 const manifestText=JSON.stringify(manifest,null,2),manifestHash=await sha256(encoder.encode(manifestText));
 archive.file('manifest.json',manifestText);
 archive.file('checksums.sha256',checksumText([...records,{path:'manifest.json',sha256:manifestHash}]));
 return archive.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:6}});
}
export async function exportBackup(){
 modal('Create backup','<div class="stack"><p class="muted tiny">Create a portable ZIP archive. Book data is stored as individual JSON files; covers and chapter images remain separate original image files. Every archive entry is verified with SHA-256 during restore.</p><label class="backup-option"><input type="checkbox" id="backupNovels" checked> Novels and chapters (including covers and images)</label><label class="backup-option"><input type="checkbox" id="backupMarks" checked> Bookmarks and highlights</label><label class="backup-option"><input type="checkbox" id="backupProgress" checked> Reading progress</label><label class="backup-option"><input type="checkbox" id="backupPastes" checked> Saved pasted chapters</label><label class="backup-option"><input type="checkbox" id="backupArchives" checked> Archives (entries, authors, tags and attached images)</label><label class="backup-option"><input type="checkbox" id="backupAppearance" checked> Appearance and reader preferences</label><div class="row"><span class="grow"></span><button id="cancelBackup">Cancel</button><button id="confirmBackup" class="primary">Create ZIP backup</button></div></div>',()=>{
 $('cancelBackup').onclick=closeModal;
 $('confirmBackup').onclick=async()=>{
  const button=$('confirmBackup');
  const selected={novels:$('backupNovels').checked,marks:$('backupMarks').checked,progress:$('backupProgress').checked,pastes:$('backupPastes').checked,archives:$('backupArchives').checked,appearance:$('backupAppearance').checked};
  if(!Object.values(selected).some(Boolean))return toast('Select at least one backup category');
  button.disabled=true;button.textContent='Preparing archive…';
  try{
   const blob=await buildArchive(selected);
   download(blob,'quiet-reader-backup.zip');
   const historyKey='qrBackupHistory',deviceId=localStorage.getItem('qrDeviceId')||'device-'+Date.now().toString(36),deviceName=localStorage.getItem('qrDeviceName')||'My device';
   let history=[];try{const saved=JSON.parse(localStorage.getItem(historyKey)||'[]');if(Array.isArray(saved))history=saved}catch{}
   history.unshift({id:'backup-'+Date.now().toString(36),createdAt:new Date().toISOString(),filename:'quiet-reader-backup.zip',type:'Universal ZIP',size:blob.size,sizeLabel:readableSize(blob.size),deviceId,deviceName});
   localStorage.setItem(historyKey,JSON.stringify(history.slice(0,50)));
   closeModal();toast('ZIP backup created');
  }catch(error){button.disabled=false;button.textContent='Create ZIP backup';alert('Could not create backup: '+(error?.message||error))}
 };
});
}
async function readZipArchive(file){
 if(!window.JSZip)throw new Error('The ZIP library did not load. Check your connection and retry.');
 const archive=await JSZip.loadAsync(file),manifestFile=archive.file('manifest.json');
 if(!manifestFile)throw new Error('The ZIP does not contain a backup manifest.');
 const manifest=JSON.parse(await manifestFile.async('string'));
 if(manifest.format!==ARCHIVE_FORMAT||manifest.archiveVersion!==ARCHIVE_VERSION)throw new Error('Unsupported backup archive format or version.');
 if(!Array.isArray(manifest.files)||manifest.checksumAlgorithm!=='SHA-256')throw new Error('The backup manifest is incomplete.');
 const seen=new Set(),verified=new Map();
 for(const record of manifest.files){
  if(!record.path||record.path.startsWith('/')||record.path.split('/').includes('..')||seen.has(record.path))throw new Error('The manifest contains an invalid or duplicate file path.');
  seen.add(record.path);
  const entry=archive.file(record.path);
  if(!entry)throw new Error('A required backup file is missing: '+record.path);
  const bytes=await entry.async('uint8array');
  if(bytes.byteLength!==record.size)throw new Error('File size mismatch: '+record.path);
  if(await sha256(bytes)!==record.sha256)throw new Error('SHA-256 verification failed: '+record.path);
  verified.set(record.path,bytes);
 }
 const checksumFile=archive.file('checksums.sha256');
 if(!checksumFile)throw new Error('The backup checksum list is missing.');
 const checksumLines=(await checksumFile.async('string')).trim().split(/\r?\n/);
 const checksums=new Map(checksumLines.map(line=>{const match=/^([a-f0-9]{64})  (.+)$/.exec(line);return match?[match[2],match[1]]:[null,null]}).filter(pair=>pair[0]));
 const manifestBytes=encoder.encode(await manifestFile.async('string'));
 if(checksums.get('manifest.json')!==await sha256(manifestBytes))throw new Error('The manifest checksum does not match.');
 for(const record of manifest.files)if(checksums.get(record.path)!==record.sha256)throw new Error('The checksum list does not match: '+record.path);
 const indexPath=manifest.libraryIndex||'library.json',indexBytes=verified.get(indexPath);
 if(!indexBytes)throw new Error('The library index is missing from the manifest.');
 const library=JSON.parse(new TextDecoder().decode(indexBytes));
 if(library.schemaVersion!==1||!Array.isArray(library.books)||!Array.isArray(library.pastes))throw new Error('The library index is invalid.');
 const readItem=async ref=>{
  if(!ref?.path||!verified.has(ref.path))throw new Error('A referenced book or paste file is missing.');
  return JSON.parse(new TextDecoder().decode(verified.get(ref.path)));
 };
 const hydrate=async value=>{
  if(value&&typeof value==='object'&&value.__quietReaderAsset){
   const bytes=verified.get(value.__quietReaderAsset);
   if(!bytes)throw new Error('An image file is missing: '+value.__quietReaderAsset);
   return 'data:'+(value.mime||'application/octet-stream')+';base64,'+bytesToBase64(bytes);
  }
  if(Array.isArray(value)){for(let i=0;i<value.length;i++)value[i]=await hydrate(value[i]);return value}
  if(value&&typeof value==='object'){for(const key of Object.keys(value))value[key]=await hydrate(value[key]);return value}
  return value;
 }; const restored=[]; for(const ref of library.books){const item=await readItem(ref);if(item.kind!=='book'||item.id!==ref.id)throw new Error('A book entry does not match its library index.');restored.push(await hydrate(item))} for(const ref of library.pastes){const item=await readItem(ref);if(item.kind!=='paste'||item.id!==ref.id)throw new Error('A paste entry does not match its library index.');restored.push(item)} const restoredArchives=[]; for(const ref of (library.archives||[])){const item=await readItem(ref);if(item.kind!=='archive'||item.id!==ref.id||!Array.isArray(item.entries)||!Array.isArray(item.authors))throw new Error('An archive entry does not match its library index.');restoredArchives.push(item)}
 return {items:restored,archives:restoredArchives,theme:library.theme,preferences:library.preferences};
}

const zipFileCache=new WeakMap();
const zipPathIndexCache=new WeakMap();
const chapterFolderCache=new WeakMap();
function zipFiles(zip){if(!zip||typeof zip!=='object')return [];let files=zipFileCache.get(zip);if(!files){files=Object.values(zip.files||{}).filter(entry=>!entry.dir);zipFileCache.set(zip,files)}return files}
function zipPathIndex(zip){let index=zipPathIndexCache.get(zip);if(index)return index;const byPath=new Map(),bySegment=new Map();for(const entry of zipFiles(zip))byPath.set(normalizedZipPath(entry.name),entry);index={byPath,bySegment};zipPathIndexCache.set(zip,index);return index}
async function primeZipPathIndex(zip,novelRecords,onProgress){
 const novelIds=new Set(novelRecords.map(record=>String(record.novel?.id??record.novel?.novelId??'').toLowerCase()).filter(Boolean));
 const byPath=new Map(),bySegment=new Map(),entries=zipFiles(zip),total=entries.length;
 for(let index=0;index<total;index++){
  const entry=entries[index],path=normalizedZipPath(entry.name),parts=pathParts(path);
  if(parts.some(part=>novelIds.has(part))){
   byPath.set(path,entry);
   for(const part of new Set(parts)){if(!bySegment.has(part))bySegment.set(part,[]);bySegment.get(part).push(entry)}
  }
  if((index+1)%2000===0){onProgress?.(index+1,total);await new Promise(resolve=>setTimeout(resolve,0))}
 }
 onProgress?.(total,total);
 zipPathIndexCache.set(zip,{byPath,bySegment});
}
function findZipEntry(zip,predicate){return zipFiles(zip).find(entry=>predicate(entry.name.split(String.fromCharCode(92)).join('/')))}
function zipImagesInFolder(zip,folder){const key=normalizedZipPath(folder),segment=pathParts(key).at(-1)||'',prefix=key?key+'/':'';return (zipPathIndex(zip).bySegment.get(segment)||[]).filter(entry=>{const path=normalizedZipPath(entry.name);return path.startsWith(prefix)&&/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(path)}).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}))}
function guessMime(name){
 const ext=String(name).split('.').pop().toLowerCase();
 return ({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif',svg:'image/svg+xml',bmp:'image/bmp',epub:'application/epub+zip',pdf:'application/pdf',txt:'text/plain'})[ext]||'application/octet-stream';
}
function safeId(){return uid()}
async function decodeHtmlChapter(html,zip,pluginId,novelId,chapterId,htmlPath=''){
 const doc=new DOMParser().parseFromString(html,'text/html');
 doc.querySelectorAll('script,style,nav,header,footer,noscript').forEach(node=>node.remove());
 const images=[];
 const base=String(htmlPath).split('/').slice(0,-1).join('/');
 for(const img of [...doc.querySelectorAll('img')]){
  const src=img.getAttribute('src')||img.getAttribute('data-src')||'';
  let decoded='';try{decoded=decodeURIComponent(src.split(/[?#]/,1)[0])}catch{decoded=src.split(/[?#]/,1)[0]}
  const filename=decoded.split('/').pop()||'';
  if(!filename)continue;
  const candidates=[base+'/'+decoded.replace(/^\.\//,''),base+'/'+filename].map(normalizedZipPath);
  const index=zipPathIndex(zip);
  const entry=candidates.map(path=>index.byPath.get(path)).find(Boolean)||
   (index.bySegment.get(String(chapterId).toLowerCase())||[]).find(item=>pathParts(item.name).at(-1)===normalizedZipPath(filename).split('/').at(-1));
  if(entry&&/^image\//i.test(guessMime(filename))){
   const bytes=await entry.async('uint8array'),mime=guessMime(filename),id=safeId();
   images.push({id,data:'data:'+mime+';base64,'+bytesToBase64(bytes),mime,name:filename});
   img.replaceWith(doc.createTextNode(String.fromCharCode(10)+'[IMAGE:'+id+']'+String.fromCharCode(10)));
  }else if(!src.startsWith('data:image/'))img.remove();
 }
 const preferred=doc.querySelector('.chapter-content,.reader-content,.content,#content,[class*="chapter-content"],[class*="reader-content"]')||doc.body;
 const blockTags=new Set(['P','DIV','SECTION','ARTICLE','H1','H2','H3','H4','H5','H6','LI','BLOCKQUOTE','BR','TR']);
 const walk=node=>{
  if(node.nodeType===Node.TEXT_NODE)return node.nodeValue||'';
  if(node.nodeType!==Node.ELEMENT_NODE)return '';
  const tag=node.tagName;if(tag==='BR')return String.fromCharCode(10);
  const inner=[...node.childNodes].map(walk).join('');
  return blockTags.has(tag)?String.fromCharCode(10).repeat(2)+inner+String.fromCharCode(10).repeat(2):inner;
 };
 let rawText=walk(preferred);
 if(!rawText.trim())rawText=preferred.textContent||doc.body?.textContent||'';
 const text=rawText.replace(/\r/g,'').split('\n').map(line=>line.replace(/[\t ]+/g,' ').trim()).filter((line,index,lines)=>line||lines[index-1]).join('\n').replace(/\n{3,}/g,'\n\n').trim();
 return {text,images};
}
function chapterHtmlEntry(zip,pluginId,novelId,chapter){
 const id=String(chapter.id??chapter.chapterId??chapter.chapterNumber??''),plugin=String(pluginId||'local'),novel=String(novelId||'');
 const all=(zipPathIndex(zip).bySegment.get(id.toLowerCase())||[]).filter(entry=>/\.html?$/i.test(entry.name));
 const exact=all.find(entry=>{const path='/'+entry.name.replace(/\\/g,'/');return path.endsWith('/'+plugin+'/'+novel+'/'+id+'/index.html')||path.endsWith('/'+novel+'/'+id+'/index.html')});
 if(exact)return exact;
 const byId=all.filter(entry=>('/'+entry.name.replace(/\\/g,'/')+'/').toLowerCase().includes('/'+id.toLowerCase()+'/'));
 if(byId.length===1)return byId[0];
 const chapterPath=String(chapter.path||'').replace(/^\/+|\/+$/g,'');
 if(chapterPath){const byPath=all.find(entry=>entry.name.replace(/\\/g,'/').toLowerCase().includes(chapterPath.toLowerCase()));if(byPath)return byPath}
 return null;
}
function normalizedZipPath(value){return String(value||'').replace(/\\/g,'/').replace(/^\.\/+/,'').replace(/\/+/g,'/').toLowerCase()}
function pathParts(value){return normalizedZipPath(value).split('/').filter(Boolean)}
function jsonString(value){if(typeof value==='string')return value;if(value==null)return '';try{return JSON.stringify(value)}catch{return String(value)}}
function chapterPayloadText(payload){
 if(typeof payload==='string')return payload;
 if(!payload||typeof payload!=='object')return '';
 for(const key of ['content','contentHtml','html','text','chapterContent','body','data','正文']){
  const value=payload[key];if(typeof value==='string'&&value.trim())return value;
 }
 return '';
}
function chapterFolderFiles(zip,pluginId,novelId,chapter,index){
 const plugin=String(pluginId||'').toLowerCase(),novel=String(novelId||'').toLowerCase();
 let cache=chapterFolderCache.get(zip);if(!cache){cache=new Map();chapterFolderCache.set(zip,cache)}
 const key=plugin+'|'+novel;let matching=cache.get(key);
 if(!matching){matching=(zipPathIndex(zip).bySegment.get(novel)||[]).filter(entry=>{const parts=pathParts(entry.name),novelAt=parts.findIndex(part=>part===novel);if(novelAt<0)return false;if(plugin&&novelAt>0&&!parts.slice(0,novelAt).includes(plugin))return false;return true});cache.set(key,matching)}
 const id=String(chapter.id??'').toLowerCase(),number=String(chapter.chapterNumber??index+1).toLowerCase();
 const exact=matching.filter(entry=>{
  const parts=pathParts(entry.name),base=parts.at(-1)||'';
  return base===id+'.json'||base===number+'.json'||parts.some(part=>part===id||part===number);
 });
 return exact.length?exact:matching;
}
function findDownloadedChapterJson(zip,pluginId,novelId,chapter,index){
 const candidates=chapterFolderFiles(zip,pluginId,novelId,chapter,index).filter(entry=>/\.json$/i.test(entry.name));
 const id=String(chapter.id??'').toLowerCase(),number=String(chapter.chapterNumber??index+1).toLowerCase();
 const exact=candidates.find(entry=>{const base=pathParts(entry.name).at(-1);return base===id+'.json'||base===number+'.json'});
 if(exact)return exact;
 const byParent=candidates.find(entry=>{const parts=pathParts(entry.name);return parts.includes(id)||parts.includes(number)});
 if(byParent)return byParent;
 const ordered=candidates.sort((a,b)=>{
  const an=Number((pathParts(a.name).at(-1)||'').replace(/\.json$/,'')),bn=Number((pathParts(b.name).at(-1)||'').replace(/\.json$/,''));
  return (Number.isFinite(an)?an:Infinity)-(Number.isFinite(bn)?bn:Infinity)||a.name.localeCompare(b.name);
 });
 return ordered[index]||null;
}
async function readDownloadedChapter(downloadZip,pluginId,novelId,chapter,index){
 if(!downloadZip)return {text:'',images:[]};
 const jsonEntry=findDownloadedChapterJson(downloadZip,pluginId,novelId,chapter,index);
 if(!jsonEntry)return {text:'',images:[]};
 let payload;try{payload=JSON.parse(await jsonEntry.async('string'))}catch{return {text:'',images:[]}}
 const raw=chapterPayloadText(payload);
 if(raw&&/<(?:p|div|br|img|h[1-6]|section)\b/i.test(raw)){
  try{return await decodeHtmlChapter(raw,downloadZip,pluginId,novelId,chapter.id,jsonEntry.name)}catch{}
 }
 let text=raw;
 if(!text&&Array.isArray(payload?.content))text=payload.content.map(jsonString).join('\n');
 const folder=pathParts(jsonEntry.name).slice(0,-1).join('/');
 const imageEntries=zipImagesInFolder(downloadZip,folder);
 const images=[];
 for(const entry of imageEntries){
  const bytes=await entry.async('uint8array'),mime=guessMime(entry.name),id=safeId();
  images.push({id,data:'data:'+mime+';base64,'+bytesToBase64(bytes),mime,name:entry.name.split('/').pop()||'image'});
  text=(text||'').replaceAll(entry.name.split('/').pop(), '[IMAGE:'+id+']');
 }
 return {text,images};
}
function normalizeChapterList(value){return Array.isArray(value)?value:value&&typeof value==='object'?Object.values(value):[]}
function readableSize(bytes){if(bytes<1024)return bytes+' B';if(bytes<1048576)return (bytes/1024).toFixed(1)+' KB';if(bytes<1073741824)return (bytes/1048576).toFixed(2)+' MB';return (bytes/1073741824).toFixed(2)+' GB'}
function makeFolderArchive(files){
 const paths=files.map(file=>String(file.webkitRelativePath||file.name||'').replace(/\\/g,'/').replace(/^\/+/,'' )).filter(Boolean);
 const roots=paths.map(path=>path.split('/')[0]);
 const sharedRoot=roots.length&&roots.every(root=>root===roots[0])&&paths.every(path=>path.includes('/'))?roots[0]:'';
 const entries={};
 files.forEach((file,index)=>{
  let name=paths[index]||String(file.name||'').replace(/\\/g,'/');
  if(sharedRoot&&name.startsWith(sharedRoot+'/'))name=name.slice(sharedRoot.length+1);
  if(!name)return;
  entries[name]={name,dir:false,async:async(type)=>{if(type==='string')return file.text();if(type==='blob')return file;const bytes=new Uint8Array(await file.arrayBuffer());return type==='arraybuffer'?bytes.buffer:bytes}};
 });
 return {files:entries,file(path){return entries[path]||entries[String(path||'').replace(/\\/g,'/')]||null}};
}
function archiveHasNovelMetadata(archive){return zipFiles(archive).some(entry=>normalizedZipPath(entry.name).includes('novelandchapters/')&&/\.json$/i.test(entry.name))}
function combineArchiveViews(primary,secondary){if(!primary)return secondary;if(!secondary||primary===secondary)return primary;const files=Object.assign(Object.create(null),primary.files||{},secondary.files||{});return {files,file(path){return files[path]||files[String(path||'').replace(/\\/g,'/')]||null}}}
function fallbackNovelRecords(archive){
 const groups=new Map();
 for(const entry of zipFiles(archive)){
  const parts=pathParts(entry.name),novelsAt=parts.indexOf('novels');
  if(novelsAt<0||!parts[novelsAt+1])continue;
  let plugin=parts[novelsAt-1]||'local',novelId=parts[novelsAt+1],rest=parts.slice(novelsAt+2);
  if(plugin==='plugins'&&rest.length>=3&&!['chapters','downloads'].includes(rest[0])){plugin=novelId;novelId=rest[0];rest=rest.slice(1)}else if(plugin==='plugins')plugin='local';
  if(rest[0]==='chapters'||rest[0]==='downloads')rest=rest.slice(1);
  if(!rest.length)continue;
  let chapterId='',chapterPath='';
  if(/index\.html?$/i.test(entry.name)||/\.(html?|json)$/i.test(entry.name)){chapterId=rest.length>1?rest[0]:String(rest[0]||'').replace(/\.(html?|json)$/i,'');chapterPath=rest.slice(0,Math.max(1,rest.length-1)).join('/')}
  else if(rest.length>1){chapterId=rest[0];chapterPath=rest[0]}
  if(!chapterId||/^(cover|thumbnail|novel|detail|metadata)$/i.test(chapterId))continue;
  if(!groups.has(novelId)){const readableName=/^\d+$/.test(novelId)?'LN Reader novel '+novelId:novelId.replace(/[_-]+/g,' ').trim();groups.set(novelId,{id:novelId,pluginId:plugin,name:readableName||'LN Reader novel '+novelId,sourceFolder:parts.slice(0,novelsAt>=0?novelsAt+2:-2).join('/'),chapters:new Map()});}
  const group=groups.get(novelId);
  if(!group.chapters.has(chapterId))group.chapters.set(chapterId,{id:chapterId,chapterNumber:chapterId,name:'Chapter '+chapterId,path:chapterPath});
 }
 if(!groups.size){for(const entry of zipFiles(archive)){const parts=pathParts(entry.name),base=parts.at(-1)||'';let plugin='local',novelId='',chapterId='',chapterPath='';if(/index\.html?$/i.test(base)&&parts.length>=3){chapterId=parts.at(-2);novelId=parts.at(-3);plugin=parts.length>=4?parts.at(-4):'local';chapterPath=chapterId}else if(/^(?:chapter[-_ ]*)?\d+\.json$/i.test(base)&&parts.length>=3){chapterId=base.replace(/\.json$/i,'');novelId=parts.at(-2);plugin=parts.length>=3?parts.at(-3):'local';chapterPath=chapterId}else continue;if(!groups.has(novelId)){const readableName=/^\d+$/.test(novelId)?'LN Reader novel '+novelId:novelId.replace(/[_-]+/g,' ').trim();groups.set(novelId,{id:novelId,pluginId:plugin,name:readableName||'LN Reader novel '+novelId,sourceFolder:parts.slice(0,-2).join('/'),chapters:new Map()});}const group=groups.get(novelId);if(!group.chapters.has(chapterId))group.chapters.set(chapterId,{id:chapterId,chapterNumber:chapterId,name:'Chapter '+chapterId,path:chapterPath})}}
 return [...groups.values()].map(group=>({entry:{name:'fallback/'+group.pluginId+'/NovelAndChapters/'+group.id+'.json'},novel:{id:group.id,pluginId:group.pluginId,name:group.name,chapters:[...group.chapters.values()].sort((a,b)=>String(a.chapterNumber).localeCompare(String(b.chapterNumber),undefined,{numeric:true}))}})).filter(record=>record.novel.chapters.length);
}
async function loadLNReaderContentSource(source){
 if(source.archive)return source.archive;
 if(source.file)return JSZip.loadAsync(source.file);
 if(source.entry)return JSZip.loadAsync(await source.entry.async('uint8array'));
 return null;
}async function loadLNReaderContentArchives(prepared){
 const loaded=[...(prepared?.contentArchives||[])];
 const sources=[...(prepared?.contentSources||[])].sort((a,b)=>{
  const priority=source=>source.label==='download.zip'?2:source.label==='novel-files.zip'?1:0;
  return priority(a)-priority(b);
 });
 for(const source of sources){  try{
   const archive=await loadLNReaderContentSource(source);
   if(archive&&!loaded.includes(archive))loaded.push(archive);
  }catch(error){console.warn('LNReader content archive could not be opened',source.label||source.entry?.name||source.file?.name,error)}
 }
 return loaded;
}
async function inspectLNReaderSources(source){
 if(!window.JSZip)throw new Error('The ZIP library did not load. Check your connection and retry.');
 const sources=Array.isArray(source)?source:[source],zipInputs=sources.filter(file=>!file.webkitRelativePath&&(/\.zip$/i.test(file.name||'')||/zip/i.test(file.type||''))),folderInputs=sources.filter(file=>file.webkitRelativePath);
 const archives=[],contentSources=[];
 if(folderInputs.length)archives.push({archive:makeFolderArchive(folderInputs),label:'Extracted folder',folder:true});
 for(const file of zipInputs){
  const base=String(file.name||'').toLowerCase();
  if(['download.zip','novel-files.zip'].includes(base)){contentSources.push({file,label:base});continue}
  archives.push({archive:await JSZip.loadAsync(file),label:base||'zip',file});
 }
 if(!archives.length&&!contentSources.length)throw new Error('Choose one or more ZIP files or an extracted LN Reader folder.');
 const metadataArchives=[];
 for(const item of archives){
  for(const entry of zipFiles(item.archive)){
   const base=(pathParts(entry.name).at(-1)||'').toLowerCase();
   if(base==='data.zip'){
    try{metadataArchives.push({archive:await JSZip.loadAsync(await entry.async('uint8array')),label:'data.zip'})}
    catch(error){console.warn('LNReader metadata archive could not be opened',entry.name,error)}
   }else if(base==='download.zip'||base==='novel-files.zip')contentSources.push({entry,parent:item.archive,label:base});
  }
 }
 const candidates=[...archives.map(item=>({archive:item.archive,label:item.label,folder:Boolean(item.folder)})),...metadataArchives.map(item=>({archive:item.archive,label:item.label,folder:false}))];
 const metadataCandidates=candidates.filter(item=>archiveHasNovelMetadata(item.archive));
 let dataZip=candidates.find(item=>item.label==='data.zip'&&archiveHasNovelMetadata(item.archive))?.archive||
  metadataCandidates.find(item=>item.label!=='novel-files.zip')?.archive||
  metadataCandidates[0]?.archive||
  candidates.find(item=>item.folder)?.archive||null;
 let contentArchives=archives.filter(item=>item.folder||
  !zipFiles(item.archive).some(entry=>['data.zip','download.zip','novel-files.zip'].includes((pathParts(entry.name).at(-1)||'').toLowerCase()))).map(item=>item.archive);
 let legacyArchive=null;
 if(!dataZip||!archiveHasNovelMetadata(dataZip)){
  const legacyLoaded=[...contentArchives];
  for(const descriptor of contentSources){
   try{const archive=await loadLNReaderContentSource(descriptor);if(archive&&!legacyLoaded.includes(archive))legacyLoaded.push(archive)}
   catch(error){console.warn('LNReader legacy archive could not be opened',descriptor.label,error)}
  }
  legacyArchive=legacyLoaded.reduce((merged,archive)=>combineArchiveViews(merged,archive),null);
  if(!dataZip)dataZip=legacyLoaded.find(archive=>archiveHasNovelMetadata(archive))||archives.find(item=>item.folder)?.archive||null;
 }
 if(!dataZip)throw new Error('No data.zip or NovelAndChapters metadata was found in the selected sources.');
 const dataFiles=zipFiles(dataZip);
 const novelEntries=dataFiles.filter(entry=>normalizedZipPath(entry.name).includes('novelandchapters/')&&/\.json$/i.test(entry.name));
 const novelRecords=[];
 for(const entry of novelEntries){
  try{const novel=JSON.parse(await entry.async('string'));if(novel&&typeof novel==='object'&&novel.chapters!==undefined)novelRecords.push({entry,novel:{...novel,chapters:normalizeChapterList(novel.chapters)}})}
  catch(error){console.warn('LNReader novel metadata JSON could not be parsed',entry.name,error)}
 }
 if(!novelEntries.length&&!novelRecords.length){
  const legacySource=legacyArchive||dataZip,novelSourceFiles=zipFiles(legacySource);
  for(const entry of novelSourceFiles.filter(entry=>/\.json$/i.test(entry.name)&&/(novels?|novel-files)/i.test(entry.name))){
   try{const novel=JSON.parse(await entry.async('string'));if(novel&&typeof novel==='object'&&novel.chapters!==undefined)novelRecords.push({entry,novel:{...novel,chapters:normalizeChapterList(novel.chapters)}})}catch{}
  }
  if(!novelRecords.length)for(const entry of novelSourceFiles.filter(entry=>/\.json$/i.test(entry.name))){
   try{const value=JSON.parse(await entry.async('string')),list=[value?.novels,value?.library?.novels,value?.data?.novels,value?.backup?.novels].find(Array.isArray);if(list)for(const novel of list)if(novel&&typeof novel==='object'&&novel.chapters!==undefined)novelRecords.push({entry,novel:{...novel,chapters:normalizeChapterList(novel.chapters)}})}catch{}
  }
 }
 let fallback=false;
 if(!novelEntries.length&&!novelRecords.length){
  let generated=fallbackNovelRecords(legacyArchive||dataZip);
  if(!generated.length&&legacyArchive&&legacyArchive!==dataZip)generated=fallbackNovelRecords(dataZip);
  for(const record of generated){novelRecords.push(record);fallback=true}
 }
 const categoryEntry=findZipEntry(dataZip,name=>pathParts(name).at(-1)==='category.json');
 let categories=[];
 if(categoryEntry){try{const parsed=JSON.parse(await categoryEntry.async('string'));categories=Array.isArray(parsed)?parsed:Array.isArray(parsed?.categories)?parsed.categories:[]}catch{}}
 const chapters=novelRecords.reduce((sum,record)=>sum+record.novel.chapters.length,0),missing=[];
 if(!novelRecords.length)missing.push(novelEntries.length?'NovelAndChapters JSON files were found, but none contained readable novel detail records; check their JSON structure and parsing errors':'No novel detail JSON or recognizable numbered chapter folders were found; no novels can be safely created');
 if(categoryEntry&&!categories.length)missing.push('category.json exists but is empty or could not be parsed; no category subcategories will be created');
 if(fallback){const rebuilt=novelRecords.filter(record=>String(record.entry?.name||'').startsWith('fallback/'));missing.push('Novel detail JSON is missing for '+rebuilt.length+' novel entr'+(rebuilt.length===1?'y':'ies')+'; titles and chapter order are reconstructed from the folder names and chapter indexes'+(rebuilt.length?' · source folders: '+rebuilt.map(record=>record.novel?.sourceFolder||record.entry?.name).filter(Boolean).slice(0,12).join(', '):''))}
 if(!categoryEntry)missing.push('category.json (LN Reader category subcategories will not be created)');
 const settingsArchives=[...archives.map(item=>item.archive),dataZip].filter((archive,index,list)=>archive&&list.indexOf(archive)===index);
 const metadataEntries=settingsArchives.flatMap(archive=>zipFiles(archive)).filter(entry=>/\.json$/i.test(entry.name)&&/(app|preference|setting|plugin|version|config|category|metadata)/i.test(entry.name));
 const settingsFiles=[];
 for(const entry of metadataEntries){try{const value=JSON.parse(await entry.async('string')),keys=value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value).slice(0,24):Array.isArray(value)?['Array · '+value.length+' items']:[typeof value];settingsFiles.push(entry.name+(entry.name.toLowerCase().includes('version')&&value&&typeof value==='object'?' · '+String(value.versionName||value.version||value.appVersion||value.name||'version field unavailable')+(value.versionCode?' · code '+value.versionCode:''):'')+(keys.length?' · '+keys.join(', '):' · empty JSON'))}catch{settingsFiles.push(entry.name+' · invalid JSON')}}
 const size=sources.reduce((sum,file)=>sum+(Number(file.size)||0),0),outerCount=archives.reduce((sum,item)=>sum+zipFiles(item.archive).length,0);
 return {dataZip,downloadZip:null,chapterArchive:null,contentArchives,contentSources,novelEntries,novelRecords,categories,categoryEntry,settingsFiles:[...new Set(settingsFiles)],jsonCount:dataFiles.filter(entry=>/\.json$/i.test(entry.name)).length,chapters,outerCount,dataCount:dataFiles.length,downloadCount:null,missing,fallback,size,expandedSize:null,folderCount:null,sourceLabel:sources.length===1?(folderInputs.length?'Extracted folder':sources[0].name||'LN Reader backup'):sources.length+' selected files'};
}
function showLNReaderJsonPreflight(file,parsed,restored){
 const books=restored.items.filter(item=>item.kind==='book'),chapters=books.reduce((sum,book)=>sum+(book.chapters||[]).length,0);
 const categorySource=parsed.categories||parsed.library?.categories||[],categories=Array.isArray(categorySource)?categorySource:Array.isArray(categorySource?.categories)?categorySource.categories:[],categoryNames=categories.map(category=>String(category.name||'').trim()).filter(Boolean);
 const keys=Object.keys(parsed||{}).map(key=>'<li>'+esc(key)+'</li>').join('');
 const html='<div class="stack"><p class="muted tiny">Preflight inspection only. Nothing has been added to your library yet.</p><div class="modal-item"><b>JSON backup</b><p>'+esc(file.name||'LN Reader JSON')+' · '+readableSize(Number(file.size)||0)+'</p><p>'+books.length+' novels · '+chapters+' chapter records · '+categories.length+' categories</p></div><div class="modal-item"><b>Detected categories</b><p>'+(categoryNames.length?categoryNames.map(esc).join(', '):'No categories included')+'</p></div><div class="modal-item"><b>Top-level JSON fields</b><ul class="tiny">'+keys+'</ul></div><p class="muted tiny">Native LN Reader 1.x JSON contains novel details only; downloaded chapter files and reading progress may not be included.</p><div class="row"><span class="grow"></span><button type="button" id="cancelLNReaderJsonPreflight">Cancel</button><button type="button" class="primary" id="confirmLNReaderJsonPreflight">Import detected content</button></div></div>';
 modal('Review LN Reader JSON',html,()=>{$('cancelLNReaderJsonPreflight').onclick=closeModal;$('confirmLNReaderJsonPreflight').onclick=()=>{closeModal();void importBackup(file,{jsonPrepared:restored})}});
}
function showLNReaderPreflight(file,report,source=file){
 const categoryNames=report.categories.map(category=>String(category.name||'').trim()).filter(Boolean);
 const settings=report.settingsFiles.length?report.settingsFiles.map(name=>'<li>'+esc(name)+'</li>').join(''):'<li>No settings, plugin settings, or version JSON detected</li>';
 const missing=report.missing.length?'<ul class="muted tiny">'+report.missing.map(item=>'<li>'+esc(item)+'</li>').join('')+'</ul>':'<p class="muted tiny">No missing metadata files detected.</p>';
 const novelRows=report.novelRecords.map(record=>{
  const novel=record.novel||{},entryName=String(record.entry?.name||'');
  const plugin=String(novel.pluginId||pathParts(entryName).find((part,index,parts)=>parts[index+1]?.toLowerCase()==='novelandchapters')||'local');
  const chapters=normalizeChapterList(novel.chapters),title=String(novel.name||novel.title||novel.sourceFolder||pathParts(entryName).at(-1)?.replace(/\.json$/i,'')||'Untitled novel');
  return '<label class="lnreader-novel-choice"><input type="checkbox" data-ln-novel-entry="'+esc(entryName)+'"><span class="lnreader-novel-choice-copy"><b>'+esc(title)+'</b><small>'+esc(plugin)+' · '+chapters.length+' chapters · content checked after selection</small><small class="lnreader-novel-source">'+esc(entryName)+'</small></span></label>';
 }).join('');
 const html='<div class="stack"><p class="muted tiny">Metadata discovery is complete. Content archives have not been opened or searched. Choose which novels to add; nothing is imported until you confirm.</p><div class="modal-item"><b>Selected source</b><p>'+esc(report.sourceLabel||file.name||'LN Reader backup')+' · '+readableSize(report.size)+' compressed</p><p>'+report.outerCount+' outer archive entries · '+report.dataCount+' metadata archive entries · '+report.jsonCount+' metadata JSON files</p></div><div class="modal-item"><b>Detected metadata</b><p>'+report.novelRecords.length+' novels · '+report.chapters+' chapter records · '+report.categories.length+' categories</p><p>'+(categoryNames.length?categoryNames.map(esc).join(', '):'No categories found')+'</p></div><div class="modal-item"><b>Settings and app metadata</b><ul class="tiny">'+settings+'</ul></div><div class="modal-item"><b>Metadata verification</b>'+missing+'</div><section class="lnreader-novel-picker"><div class="lnreader-novel-picker-head"><b>Select novels to import</b><span id="lnReaderSelectedCount" class="muted tiny">0 selected</span></div><input id="lnReaderNovelSearch" type="search" placeholder="Search novel title, source or plugin…" autocomplete="off"><div class="row wrap"><button type="button" id="lnReaderSelectAll">Select all shown</button><button type="button" id="lnReaderClearSelection">Clear selection</button></div><div id="lnReaderNovelChoices" class="lnreader-novel-choices">'+(novelRows||'<p class="muted tiny">No novels were detected.</p>')+'</div></section><p class="muted tiny">After confirmation, the importer opens the available content archives and checks chapter files for selected novels only. Missing files do not remove chapter metadata.</p><div class="row"><span class="grow"></span><button type="button" id="cancelLNReaderPreflight">Cancel</button><button type="button" class="primary" id="confirmLNReaderPreflight" disabled>Import selected novels</button></div></div>';
 modal('Review LN Reader backup',html,()=>{
  const list=$('lnReaderNovelChoices'),search=$('lnReaderNovelSearch'),confirm=$('confirmLNReaderPreflight'),count=$('lnReaderSelectedCount'),selected=new Set();
  const update=()=>{const checked=[...list.querySelectorAll('[data-ln-novel-entry]:checked')];selected.clear();checked.forEach(input=>selected.add(input.dataset.lnNovelEntry));count.textContent=selected.size+' selected';confirm.disabled=!selected.size;confirm.textContent=selected.size?'Import '+selected.size+' selected novel'+(selected.size===1?'':'s'):'Import selected novels'};
  const filter=()=>{const query=search.value.trim().toLocaleLowerCase();list.querySelectorAll('.lnreader-novel-choice').forEach(row=>row.classList.toggle('hidden',Boolean(query)&&!row.textContent.toLocaleLowerCase().includes(query)))};
  list.addEventListener('change',update);search.addEventListener('input',filter);
  $('lnReaderSelectAll').onclick=()=>{list.querySelectorAll('.lnreader-novel-choice:not(.hidden) [data-ln-novel-entry]').forEach(input=>input.checked=true);update()};
  $('lnReaderClearSelection').onclick=()=>{list.querySelectorAll('[data-ln-novel-entry]').forEach(input=>input.checked=false);update()};
  $('cancelLNReaderPreflight').onclick=closeModal;
  confirm.onclick=()=>{const selectedEntryNames=[...selected];closeModal();void importBackup(source,{prepared:report,selectedEntryNames})};
  update();
 });
}
function readLNReaderCategoryRegistry(){try{const value=JSON.parse(localStorage.getItem('qrLNReaderCategories')||'[]');return Array.isArray(value)?value.map(name=>String(name||'').trim()).filter(Boolean):[]}catch{return []}}
function createLNReaderCategoryResolver(){const names=[],byKey=new Map();for(const value of [...readLNReaderCategoryRegistry(),...state.books.filter(book=>book.source==='lnreader').flatMap(book=>book.lnReader?.categories||[])]){const clean=String(value||'').trim(),key=clean.toLocaleLowerCase();if(clean&&!byKey.has(key)){byKey.set(key,clean);names.push(clean)}}return{name(name){const clean=String(name||'').trim();if(!clean)return '';const key=clean.toLocaleLowerCase();if(byKey.has(key))return byKey.get(key);byKey.set(key,clean);names.push(clean);return clean},all(){return [...names]}}}
let activeLNReaderProgress=null;
function showLNReaderImportProgress(totalNovels,totalChapters){
 const html='<div class="stack ln-import-progress"><div class="ln-import-stage" id="lnImportStage">Preparing selected novels…</div><div class="ln-import-progress-track" role="progressbar" aria-label="LN Reader import progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="lnImportProgressFill"></span></div><div class="row between ln-import-progress-meta"><b id="lnImportPercent">0%</b><span id="lnImportCounts">0 / '+totalChapters+' chapters · 0 / '+totalNovels+' novels</span></div><div class="ln-import-current"><small>Currently processing</small><b id="lnImportNovel">Preparing archive</b><span id="lnImportChapter">Opening selected content archives…</span></div><div class="ln-import-subtext" id="lnImportSubtext">The import will continue in this window. Please keep this tab open.</div></div>';
 modal('Importing LN Reader backup',html,()=>{const close=$('modalClose');if(close)close.hidden=true});
 const update=(state={})=>{
  const processed=Math.max(0,Number(state.processedChapters)||0),percent=totalChapters?Math.min(100,Math.round(processed/totalChapters*100)):(state.completed?100:0);
  const fill=$('lnImportProgressFill'),track=document.querySelector('.ln-import-progress-track'),label=$('lnImportPercent'),counts=$('lnImportCounts'),stage=$('lnImportStage'),novel=$('lnImportNovel'),chapter=$('lnImportChapter'),sub=$('lnImportSubtext');
  if(!fill||!track)return;
  fill.style.width=percent+'%';track.setAttribute('aria-valuenow',String(percent));
  if(label)label.textContent=percent+'%';
  if(counts)counts.textContent=processed+' / '+totalChapters+' chapters · '+(state.completedNovels||0)+' / '+totalNovels+' novels';
  if(stage)stage.textContent=state.stage||'Importing selected novels…';
  if(novel)novel.textContent=state.novel||'Preparing archive';
  if(chapter)chapter.textContent=state.chapter||'Please wait…';
  if(sub)sub.textContent=state.subtext||'The import will continue in this window. Please keep this tab open.';
  track.classList.toggle('is-indeterminate',Boolean(state.indeterminate));
  if(state.error){const close=$('modalClose');if(close){close.hidden=false;close.style.display='grid';close.onclick=closeModal}}
 };
 activeLNReaderProgress=update;
 return update;
}
async function readLNReaderArchive(prepared,onBook,selectedEntryNames){
 const dataZip=prepared?.dataZip;
 if(!dataZip)throw new Error('This is not a recognised LN Reader archive or extracted backup folder.');
 const novelEntries=prepared?.novelEntries||[];
 const categories=prepared?.categories||[];
 const categoryRegistry=createLNReaderCategoryResolver();
 const categoryNames=new Map(categories.map(category=>[Number(category.id),categoryRegistry.name(category.name)]).filter(([,name])=>name));
 const importedCategories=new Set([...categoryNames.values()].filter(Boolean));
 const novelRecords=prepared?.novelRecords||[];
 const selectedSet=Array.isArray(selectedEntryNames)?new Set(selectedEntryNames):null;
 const selectedRecords=(novelRecords.length?novelRecords:novelEntries.map(entry=>({entry,novel:null}))).filter(record=>!selectedSet||selectedSet.has(String(record.entry?.name||'')));
 if(selectedSet&&!selectedRecords.length)throw new Error('Select at least one novel to import.');
 const expectedChapters=selectedRecords.reduce((sum,record)=>sum+normalizeChapterList(record.novel?.chapters).length,0);
 const updateProgress=showLNReaderImportProgress(selectedRecords.length,expectedChapters);
 const progress={processedChapters:0,completedNovels:0};
 updateProgress({...progress,stage:'Opening selected content archives…',novel:'Preparing archive',chapter:'Loading downloaded chapter ZIPs…',indeterminate:true,subtext:'Large archives can take a while to open. Progress will update as entries are indexed and chapters are processed.'});
 const contentArchives=await loadLNReaderContentArchives(prepared);
 const chapterSources=[...contentArchives,dataZip].filter((archive,index,list)=>archive&&list.indexOf(archive)===index);
 const downloadZip=chapterSources.reduce((merged,archive)=>combineArchiveViews(merged,archive),null)||dataZip;
 updateProgress({...progress,stage:'Indexing selected novel files…',novel:'Scanning archive directory',chapter:'Finding paths for selected novel IDs…'});
 await primeZipPathIndex(downloadZip,selectedRecords,(done,total)=>updateProgress({...progress,stage:'Indexing selected novel files…',novel:'Scanning archive directory',chapter:done+' / '+total+' archive entries checked',indeterminate:true,subtext:'Only paths matching the selected novels are retained in the lookup index.'}));
 updateProgress({...progress,stage:'Starting chapter import…',novel:'Preparing first selected novel',chapter:'Content index ready'});
 const items=[];let importedBooks=0,totalChapters=0,readableChapters=0;
 for(const record of selectedRecords){
  const entry=record.entry;let novel=record.novel;
  if(!novel){try{novel=JSON.parse(await entry.async('string'))}catch{continue}}
  if(!novel||typeof novel!=='object'||!Array.isArray(novel.chapters))continue;
  const id=String(novel.id??pathParts(entry.name).at(-1)?.replace(/\.json$/i,'')??'');
  const pluginId=String(novel.pluginId||pathParts(entry.name).find((part,index,parts)=>part.toLowerCase()==='novelandchapters'?false:parts[index+1]?.toLowerCase()==='novelandchapters')||'local');
  const tags=String(novel.genres||'').split(',').map(value=>value.trim()).filter(Boolean);
  const novelCategories=categories.filter(category=>(Array.isArray(category.novelIds)?category.novelIds.map(String):String(category.novelIds||'').split(',')).includes(id)||Number(category.novelId)===Number(id)).map(category=>categoryNames.get(Number(category.id))).filter(Boolean).map(name=>categoryRegistry.name(name));
  const book=freshBook('lnreader',String(novel.name||'Imported LNReader novel'));
  book.author=String(novel.author||'');book.summary=String(novel.summary||'');
  const detailFields=Object.fromEntries(Object.entries(novel).filter(([key,value])=>!['chapters','cover','name','title','author','summary','novelSummary','genres','genre','categories','categoryIds'].includes(key)&&value!==undefined&&value!==null&&value!==''));
  const sourceNotes=lnReaderNotes(novel,novel.chapters,[
   novel.artist?'Artist: '+String(novel.artist):'',
   novel.status?'Status: '+String(novel.status):'',
   novel.path?'Original path: '+String(novel.path):'',
   Object.keys(detailFields).length?'Additional backup metadata:\n'+JSON.stringify(detailFields,null,2):''
  ]);
  book.notes=[String(book.notes||'').trim(),sourceNotes].filter(Boolean).join('\n\n---\n\n');
  book.tags=[...new Set(tags)];
  book.lnReader={pluginId,originalId:id,path:String(novel.path||''),status:novel.status||'',artist:novel.artist||'',sourceUrl:String(novel.sourceUrl||''),novelUrl:String(novel.novelUrl||''),categories:novelCategories,source:'LNReader'};
  const novelDownloadFiles=downloadZip?(zipPathIndex(downloadZip).bySegment.get(id.toLowerCase())||[]).filter(item=>{
   const parts=pathParts(item.name),at=parts.indexOf(id.toLowerCase());
   return at>=0&&(!pluginId||parts.slice(0,at).includes(pluginId.toLowerCase())||parts.length-at>1);
  }):[];  const cover=novelDownloadFiles.find(item=>/(^|\/)(cover|thumbnail)\.(png|jpe?g|webp|gif|avif)$/i.test(normalizedZipPath(item.name)));
  if(typeof novel.cover==='string'&&/^https?:\/\//i.test(novel.cover))book.cover=novel.cover;
  else if(cover){const bytes=await cover.async('uint8array');book.cover='data:'+guessMime(cover.name)+';base64,'+bytesToBase64(bytes)}
  const ordered=novel.chapters.map((chapter,index)=>({chapter,index})).sort((a,b)=>{
   const ap=Number(a.chapter.position??a.chapter.chapterNumber??a.index+1),bp=Number(b.chapter.position??b.chapter.chapterNumber??b.index+1);
   return ap-bp||a.index-b.index;
  });
  let lastReadIndex=-1,lastReadAt=0;book.readingHistory=[];
  for(let position=0;position<ordered.length;position++){
   const {chapter}=ordered[position],chapterTitle=String(chapter.name||chapter.title||'Chapter '+(position+1)),novelTitle=String(novel.name||id);
   updateProgress({...progress,stage:'Importing chapter content…',novel:novelTitle,chapter:'Chapter '+(position+1)+' / '+ordered.length+' · '+chapterTitle});
   const decoded=await readDownloadedChapter(downloadZip,pluginId,id,chapter,position);
   if(position&&position%12===0)await new Promise(resolve=>setTimeout(resolve,0));
   if(position&&position%50===0)toast('LN Reader import · '+novelTitle+' · '+position+'/'+ordered.length+' chapters');
   let text=decoded.text,images=decoded.images;
   if(!text&&downloadZip){
    const html=chapterHtmlEntry(downloadZip,pluginId,id,chapter);
    if(html){try{const result=await decodeHtmlChapter(await html.async('string'),downloadZip,pluginId,id,chapter.id,html.name);text=result.text;images=result.images}catch(error){console.warn('LNReader chapter import failed',chapter.name,error)}}
   }
   const now=Date.now(),readAt=chapter.readTime?new Date(chapter.readTime).getTime():0,chapterIndex=book.chapters.length;   if(readAt>lastReadAt){lastReadAt=readAt;lastReadIndex=chapterIndex}
   if(chapter.readTime)book.readingHistory.push({chapter:chapterIndex,readAt:chapter.readTime});
   book.chapters.push({
    title:String(chapter.name||chapter.title||'Chapter '+(position+1)),text,images,
    createdAt:chapter.releaseTime?new Date(chapter.releaseTime).getTime()||now:now,    updatedAt:chapter.updatedTime?new Date(chapter.updatedTime).getTime()||now:now,
    lnReader:{id:chapter.id,url:lnReaderChapterUrl(chapter,novel),path:chapter.path||'',chapterNumber:chapter.chapterNumber??position+1,page:chapter.page??'1',scanlator:chapter.scanlator||'',read:chapter.unread===false,downloaded:Boolean(chapter.isDownloaded)||Boolean(text||images.length),progress:Number(chapter.progress)||0,timeSpent:Number(chapter.timeSpent)||0}
   });
   if(chapter.bookmark)book.bookmarks.push({id:safeId(),chapter:chapterIndex,offset:0,text:String(chapter.name||'Chapter '+(position+1)),created:now});
   progress.processedChapters++;
   updateProgress({...progress,stage:'Importing chapter content…',novel:novelTitle,chapter:'Completed '+(position+1)+' / '+ordered.length+' chapters'});
   if(position%8===7)await new Promise(resolve=>setTimeout(resolve,0));
  }
  book.progress={chapter:Math.max(0,lastReadIndex),offset:0};book.readingHistory=book.readingHistory.slice(-100);book.updated=Date.now();
  totalChapters+=book.chapters.length;readableChapters+=book.chapters.filter(chapter=>String(chapter.text||'').trim()).length;
  if(onBook){await onBook(book);items.push({id:book.id,kind:'book'});importedBooks++;if(importedBooks%3===0)toast('LN Reader import · '+importedBooks+' novels saved');await new Promise(resolve=>setTimeout(resolve,0))}else{items.push(book);importedBooks++}
  progress.completedNovels++;
  updateProgress({...progress,stage:'Novel saved successfully',novel:String(novel.name||id),chapter:ordered.length?'All '+ordered.length+' chapters processed':'No chapter records in this novel',subtext:'Saved '+progress.completedNovels+' of '+selectedRecords.length+' selected novels.'});
 }
 if(!importedBooks)throw new Error('No readable novels were found in this LNReader backup.');
 updateProgress({...progress,completed:true,stage:'Import completed',novel:'All selected novels saved',chapter:progress.processedChapters+' / '+expectedChapters+' chapters processed',subtext:'Finishing the import record and refreshing your library…'});
 // Persist each completed novel before moving on, so the importer does not retain every
 // novel and its decoded images in RAM until the entire archive finishes.
 return {items,theme:null,preferences:null,source:'lnreader-zip',persisted:Boolean(onBook),lnReaderCategories:categoryRegistry.all(),importCategories:[...importedCategories],stats:{books:importedBooks,chapters:totalChapters,readable:readableChapters}};
}
function lnReaderChapterUrl(chapter,novel){
 const raw=chapter?.url??chapter?.chapterUrl??chapter?.link??chapter?.path??'';
 if(!raw)return '';
 const value=String(raw).trim();
 if(!value)return '';
 try{return new URL(value,novel?.novelUrl||novel?.sourceUrl||undefined).href}catch{return value}
}
function lnReaderNotes(novel,chapters,extraLines=[]){
 const list=Array.isArray(chapters)?chapters:[];
 const rows=list.map((chapter,index)=>{
  const title=String(chapter?.name||chapter?.title||'Chapter '+(index+1));
  const url=lnReaderChapterUrl(chapter,novel);
  return (index+1)+'. '+title+'\n   Chapter URL: '+(url||'Not included in backup');
 });
 return [
  'LN Reader source details',
  'Source: '+String(novel?.source||novel?.pluginId||'LN Reader'),
  'Novel URL: '+String(novel?.novelUrl||'Not included in backup'),
  novel?.sourceUrl?'Source website: '+String(novel.sourceUrl):'',
  novel?.summary||novel?.novelSummary?'Summary: '+String(novel.summary||novel.novelSummary):'',
  ...extraLines,
  'Chapters ('+list.length+'):',
  ...(rows.length?rows:['No chapters were included in this backup.'])
 ].filter(Boolean).join('\n\n');
}
function parseLNReaderJson(data){
 const candidates=[Array.isArray(data)?data:undefined,data?.novels,data?.library?.novels,data?.data?.novels,data?.backup?.novels,data?.items];
 const novels=candidates.find(Array.isArray);
 if(!novels)throw new Error('The JSON file is not a supported LNReader backup. Select the native LNReader backup.json export.');
 const categorySource=data?.categories||data?.library?.categories||[];
 const categories=Array.isArray(categorySource)?categorySource:Array.isArray(categorySource?.categories)?categorySource.categories:[];
 const categoryRegistry=createLNReaderCategoryResolver();
 const categoryNames=new Map(categories.map(category=>[Number(category.id),categoryRegistry.name(category.name)]));
 const items=novels.map(novel=>{
  const title=String(novel.name||novel.title||novel.novelName||'Imported LNReader novel');
  const book=freshBook('lnreader',title);
  book.author=String(novel.author||'');
  book.summary=String(novel.summary||novel.novelSummary||'');
  book.cover=String(novel.cover||novel.novelCover||'');
  const genreText=novel.genres||novel.genre||'';
  const ids=String(novel.categoryIds||'').split(',').map(value=>Number(value.trim())).filter(Number.isFinite);
  const categoryValues=Array.isArray(novel.categories)?novel.categories.map(value=>typeof value==='string'?value:categoryNames.get(Number(value?.id))||'').filter(Boolean):[];
  book.tags=[...new Set(String(genreText).split(',').map(x=>x.trim()).filter(Boolean))];
  const sourceChapters=normalizeChapterList(novel.chapters);
  book.chapters=sourceChapters.map((chapter,index)=>({title:String(chapter.name||chapter.title||'Chapter '+(index+1)),text:String(chapter.text||chapter.content||''),images:[],createdAt:Date.now(),updatedAt:Date.now(),lnReader:{id:chapter.id,url:lnReaderChapterUrl(chapter,novel),path:chapter.path||'',read:Boolean(chapter.read||chapter.unread===false),progress:Number(chapter.progress)||0,bookmark:Boolean(chapter.bookmark)}}));
  book.progress={chapter:Math.max(0,book.chapters.findLastIndex(chapter=>chapter.lnReader?.read)),offset:0};
  book.bookmarks=book.chapters.flatMap((chapter,index)=>chapter.lnReader?.bookmark?[{id:safeId(),chapter:index,offset:0,text:chapter.title,created:Date.now()}]:[]);
  const extraMetadata=Object.fromEntries(Object.entries(novel).filter(([key,value])=>!['chapters','cover','name','title','author','summary','novelSummary','genres','genre','categories','categoryIds'].includes(key)&&value!==undefined&&value!==null&&value!==''));
  const sourceNotes=lnReaderNotes(novel,sourceChapters,Object.keys(extraMetadata).length?['Additional backup metadata:\n'+JSON.stringify(extraMetadata,null,2)]:[]);
  book.notes=[String(book.notes||'').trim(),sourceNotes].filter(Boolean).join('\n\n---\n\n');
  book.lnReader={legacy:!book.chapters.length,originalId:novel.novelId??novel.id??null,sourceId:novel.sourceId??null,source:novel.source||'',sourceUrl:novel.sourceUrl||'',novelUrl:novel.novelUrl||'',categoryIds:novel.categoryIds||'',categories:[...new Set([...ids.map(id=>categoryNames.get(id)).filter(Boolean),...categoryValues].map(name=>categoryRegistry.name(name)).filter(Boolean))]};
  book.updated=Date.now();
  return book;
 });
 if(!items.length)throw new Error('The LNReader JSON backup contains no novels.');
 // Imported LN Reader categories are stored on the book and in the dedicated
 // LN Reader category registry, separate from the app-wide custom tags.
 const importCategories=[...new Set([...categories.map(category=>categoryRegistry.name(category.name)),...items.flatMap(book=>book.lnReader?.categories||[])])].filter(Boolean);
 return {items,theme:null,preferences:null,source:'lnreader-json',lnReaderCategories:categoryRegistry.all(),importCategories,stats:{books:items.length,chapters:items.reduce((sum,book)=>sum+book.chapters.length,0),readable:items.reduce((sum,book)=>sum+book.chapters.filter(chapter=>String(chapter.text||'').trim()).length,0)}};
}
async function createGalleryFromZipEntries(file,entries){
 if(!entries.length)throw new Error('No supported images were found in this ZIP.');
 const title=String(file.name||'Image gallery').replace(/[.]zip$/i,'')||'Imported gallery';
 const book=freshBook('gallery',title);
 book.gallery={images:[],view:'grid',history:[],createdAt:Date.now(),lastOpenedAt:null};
 for(const entry of entries){
  const blob=await entry.async('blob');
  const name=entry.name.split('/').pop()||'Image';
  const imageFile=new File([blob],name,{type:blob.type||guessMime(name)});
  const data=await dataURL(imageFile);
  book.gallery.images.push({id:safeId(),name,data,mime:imageFile.type,size:blob.size,addedAt:Date.now(),lastOpenedAt:null,notes:'',locked:false,history:[]});
 }
 if(book.gallery.images[0])book.cover=book.gallery.images[0].data;
 await put(book);await refresh();openBook(book.id);renderGallery();
 toast('Gallery imported · '+book.gallery.images.length+' images');
}
export async function importZipCollection(file,mode='library'){
 if(!window.JSZip)throw new Error('The ZIP library did not load. Check your connection and retry.');
 const archive=await JSZip.loadAsync(file);
 const files=zipFiles(archive);
 if(archive.file('manifest.json')||findZipEntry(archive,name=>name.toLowerCase()==='data.zip'||name.toLowerCase().endsWith('/data.zip')))return importBackup(file);
 const images=files.filter(entry=>/[.](png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(entry.name));
 if(mode==='gallery'){
  if(state.screen==='book'&&state.book?.source==='gallery'){
   const selected=[];
   for(const entry of images){const blob=await entry.async('blob');const name=entry.name.split('/').pop()||'Image';selected.push(new File([blob],name,{type:blob.type||guessMime(name)}))}
   if(!selected.length)throw new Error('No supported images were found in this ZIP.');
   return importGalleryFiles(selected);
  }
  return createGalleryFromZipEntries(file,images);
 }
 const epubs=files.filter(entry=>/[.]epub$/i.test(entry.name));
 const pdfs=files.filter(entry=>/[.]pdf$/i.test(entry.name));
 const txts=files.filter(entry=>/[.]txt$/i.test(entry.name));
 if(!epubs.length&&!pdfs.length&&!txts.length)return createGalleryFromZipEntries(file,images);
 for(const entry of epubs){const blob=await entry.async('blob');await importEPUB(new File([blob],entry.name.split('/').pop(),{type:'application/epub+zip'}))}
 for(const entry of pdfs){const blob=await entry.async('blob');await importPDF(new File([blob],entry.name.split('/').pop(),{type:'application/pdf'}))}
 if(txts.length){
  const paths=txts.map(entry=>({entry,parts:entry.name.split('/').filter(Boolean)}));
  const sharedFirst=paths.length&&paths.every(item=>item.parts.length>1&&item.parts[0]===paths[0].parts[0])?paths[0].parts[0]:null;
  const secondFolders=new Set(paths.map(item=>item.parts[1]).filter(Boolean));
  const commonRoot=sharedFirst&&paths.every(item=>item.parts.length>2)&&(['books','novels','library','backup','export','archive'].includes(sharedFirst.toLowerCase())||secondFolders.size>1)?sharedFirst:null;
  const groups=new Map();
  for(const item of paths){
   const relative=commonRoot?item.parts.slice(1):item.parts;
   const key=relative.length>1?relative[0]:'__root__';
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push({entry:item.entry,relative:relative.join('/')});
  }
  for(const group of groups.values()){
   const wrapped=await Promise.all(group.map(async item=>({name:item.relative.split('/').pop(),webkitRelativePath:item.relative,text:()=>item.entry.async('string')})));
   await importTextBook(wrapped);
  }
 }
 if(epubs.length||pdfs.length||txts.length)toast('ZIP import complete · '+(epubs.length+pdfs.length+txts.length)+' book files');
}

function parseLegacyBackup(data){
 if(data.format!==LEGACY_FORMAT)throw new Error('This is not a supported Quiet Reader backup.');
 if(![2,3].includes(Number(data.version)))throw new Error('Unsupported legacy JSON backup version.');
 const items=data.items||[...(data.books||[]),...(data.pastes||[])];
 if(!Array.isArray(items))throw new Error('The JSON backup does not contain a valid item list.');
 return {items,theme:data.theme,preferences:data.preferences};
}
function applyPreferences(data){
 if(data.theme)applyTheme(data.theme);
 if(data.preferences){
  for(const [key,value] of Object.entries({qrTagColors:data.preferences.tagColors,qrLibraryView:data.preferences.libraryView,qrLibrarySort:data.preferences.librarySort,qrAutoReadHighlight:data.preferences.autoReadHighlight,qrArchiveSettings:data.preferences.archiveSettings})){
   if(value!==undefined&&value!==null)localStorage.setItem(key,value);
  }
 }
}
export async function importBackup(file,options={}){
 try{
  let restored;
  const sources=Array.isArray(file)?file:[file],first=sources[0];
  const isFolder=sources.some(source=>source?.webkitRelativePath);
  const isZipSources=isFolder||sources.length>1||sources.some(source=>/\.zip$/i.test(source?.name||'')||/zip/i.test(source?.type||''));
  if(isZipSources){
   if(sources.length===1&&!isFolder&&!options.prepared){
    const archive=await JSZip.loadAsync(first);    if(archive.file('manifest.json'))restored=await readZipArchive(first);
    else{const prepared=await inspectLNReaderSources(sources);showLNReaderPreflight(first,prepared,sources);return}
   }else{
    const prepared=options.prepared||await inspectLNReaderSources(sources);
    if(!options.prepared){showLNReaderPreflight(first,prepared,sources);return}
    restored=await readLNReaderArchive(prepared,put,options.selectedEntryNames);
   }
  }else if(options.jsonPrepared){restored=options.jsonPrepared}
  else{
   const parsed=JSON.parse(await first.text());
   try{restored=parseLegacyBackup(parsed)}catch{restored=parseLNReaderJson(parsed);showLNReaderJsonPreflight(first,parsed,restored);return}
  }
  if(!restored.persisted&&(!Array.isArray(restored.items)||restored.items.some(item=>!item||!item.id||!['book','paste'].includes(item.kind))||!Array.isArray(restored.archives||[])||(restored.archives||[]).some(item=>!item||!item.id||item.kind!=='archive'||!Array.isArray(item.entries)||!Array.isArray(item.authors))))throw new Error('The backup contains an invalid book, paste or archive record.');
  // LN Reader novels are committed one at a time to bound peak memory. Other backups
  // retain the existing all-at-once validation and write path.
  if(!restored.persisted){const currentArchives=(await getAll()).filter(item=>item?.kind==='archive'&&Array.isArray(item.entries)&&Array.isArray(item.authors));const archiveMerge=mergeArchiveRecords(currentArchives,restored.archives||[]);await putMany([...restored.items,...archiveMerge.changed]);}
  applyPreferences(restored);
  if(Array.isArray(restored.lnReaderCategories))localStorage.setItem('qrLNReaderCategories',JSON.stringify(restored.lnReaderCategories));
  if(restored.source==='lnreader-zip'||restored.source==='lnreader-json'){
   const stats=restored.stats||{books:restored.items?.length||0,chapters:0,readable:0},historyKey='qrLNReaderImportHistory';
   let history=[];try{const saved=JSON.parse(localStorage.getItem(historyKey)||'[]');if(Array.isArray(saved))history=saved}catch{}
   const names=sources.map(source=>String(source.webkitRelativePath||source.name||'LN Reader source')).filter(Boolean),folderName=String(sources.find(source=>source.webkitRelativePath)?.webkitRelativePath||'').split('/')[0];
   const bytes=sources.reduce((sum,source)=>sum+(Number(source.size)||0),0);
   const totalBackupNovels=Number(options.prepared?.novelRecords?.length)||Number(stats.books)||0,importedNovelCount=Number(stats.books)||0,customImport=Boolean(options.prepared&&Array.isArray(options.selectedEntryNames)&&options.selectedEntryNames.length<totalBackupNovels),sourceName=isFolder?(folderName||'Extracted LN Reader folder'):names.length===1?names[0]:names.slice(0,3).join(', ')+(names.length>3?' +'+(names.length-3)+' more':''),report={id:'lnr-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7),importedAt:Date.now(),selectedNovels:importedNovelCount,totalBackupNovels,customImport,originalName:sourceName,name:customImport?'Custom backup import · '+sourceName:sourceName,files:names.slice(0,100),format:isFolder?'Extracted folder':sources.some(source=>/\.zip$/i.test(source.name||''))?'ZIP archive':'JSON backup',sizeBytes:bytes,novels:importedNovelCount,chapters:Number(stats.chapters)||0,readableChapters:Number(stats.readable)||0,categories:restored.importCategories||[],settingsFiles:options.prepared?.settingsFiles||[]};
   history.unshift(report);localStorage.setItem(historyKey,JSON.stringify(history));
  }  if(restored.source==='lnreader-json'){
   toast('LNReader 1.x · '+restored.items.length+' novels imported; chapter files and reading progress are not in this backup');
  }else if(restored.source==='lnreader-zip'){
   const stats=restored.stats||{books:restored.items.length,chapters:0,readable:0};
   toast('LN Reader imported · '+stats.books+' novels · '+stats.chapters+' chapters · '+stats.readable+' with text');
  }else toast('Backup restored · '+restored.items.length+' entries imported');
  location.reload();
 }catch(error){
  if(activeLNReaderProgress){activeLNReaderProgress({error:true,stage:'Import could not be completed',novel:'The import stopped before completion',chapter:error?.message||String(error),subtext:'Your already-saved novels remain in the library. Close this message and retry after resolving the issue.'});activeLNReaderProgress=null}
  else alert('Could not restore backup: '+(error?.message||error));
 }
}