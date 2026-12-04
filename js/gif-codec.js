// Local GIF89a encoder with a shared adaptive palette and delta-frame encoding.
// The palette is sampled across the whole animation to avoid per-frame colour flicker.
function buildAdaptivePalette(frames,width,height,size){
 const histogram=new Uint32Array(32768),total=width*height*frames.length,step=Math.max(1,Math.ceil(total/240000));
 let globalIndex=0;
 for(const frame of frames){const data=frame.data;for(let p=0;p<data.length;p+=4){if(globalIndex++%step)continue;const key=((data[p]>>3)<<10)|((data[p+1]>>3)<<5)|(data[p+2]>>3);histogram[key]++}}
 const points=[];
 for(let key=0;key<histogram.length;key++){const count=histogram[key];if(count)points.push({r:((key>>10)&31)*8+4,g:((key>>5)&31)*8+4,b:(key&31)*8+4,count})}
 if(!points.length)points.push({r:0,g:0,b:0,count:1});
 const range=box=>{let r0=255,r1=0,g0=255,g1=0,b0=255,b1=0,weight=0;for(const p of box){r0=Math.min(r0,p.r);r1=Math.max(r1,p.r);g0=Math.min(g0,p.g);g1=Math.max(g1,p.g);b0=Math.min(b0,p.b);b1=Math.max(b1,p.b);weight+=p.count}return{r:r1-r0,g:g1-g0,b:b1-b0,weight}};
 const boxes=[points];
 while(boxes.length<size){let chosen=-1,best=-1,axis='r';for(let i=0;i<boxes.length;i++){const box=boxes[i];if(box.length<2)continue;const span=range(box),channel=span.r>=span.g&&span.r>=span.b?'r':span.g>=span.b?'g':'b',score=span[channel]*Math.log2(span.weight+1);if(score>best){best=score;chosen=i;axis=channel}}if(chosen<0)break;const box=boxes.splice(chosen,1)[0].sort((a,b)=>a[axis]-b[axis]);const totalWeight=box.reduce((sum,p)=>sum+p.count,0);let acc=0,split=1;for(;split<box.length;split++){acc+=box[split-1].count;if(acc>=totalWeight/2)break}boxes.push(box.slice(0,split),box.slice(split))}
 const palette=new Uint8Array(size*3);
 boxes.forEach((box,index)=>{let weight=0,r=0,g=0,b=0;for(const p of box){weight+=p.count;r+=p.r*p.count;g+=p.g*p.count;b+=p.b*p.count}const at=index*3;palette[at]=Math.round(r/weight);palette[at+1]=Math.round(g/weight);palette[at+2]=Math.round(b/weight)});
 for(let i=boxes.length;i<size;i++){const from=Math.max(0,boxes.length-1)*3;palette.set(palette.subarray(from,from+3),i*3)}
 return palette;
}
function buildPaletteLookup(palette,size){const lookup=new Uint8Array(32768);for(let key=0;key<32768;key++){const r=((key>>10)&31)*8+4,g=((key>>5)&31)*8+4,b=(key&31)*8+4;let best=Infinity,index=0;for(let i=0;i<size;i++){const p=i*3,dr=r-palette[p],dg=g-palette[p+1],db=b-palette[p+2],distance=dr*dr*0.30+dg*dg*0.59+db*db*0.11;if(distance<best){best=distance;index=i}}lookup[key]=index}return lookup}
export function encodeGif(frames,width,height,fps,paletteBits=8){
 if(!frames.length)throw new Error('No frames were supplied.');
 const bits=Math.max(6,Math.min(8,Number(paletteBits)||8)),paletteSize=1<<bits;
 const palette=buildAdaptivePalette(frames,width,height,paletteSize),lookup=buildPaletteLookup(palette,paletteSize),bytes=[];
 const push=(...values)=>bytes.push(...values),word=value=>push(value&255,(value>>8)&255),text=value=>{for(let i=0;i<value.length;i++)push(value.charCodeAt(i))};
 const subBlocks=data=>{for(let i=0;i<data.length;i+=255){const part=data.subarray(i,Math.min(i+255,data.length));push(part.length);for(const value of part)push(value)}push(0)};
 const lzw=pixels=>{const clear=1<<bits,end=clear+1;let codeSize=bits+1,nextCode=end+1,dictionary=new Map();const output=[];let accumulator=0,accumulatorBits=0;const emit=code=>{accumulator|=code<<accumulatorBits;accumulatorBits+=codeSize;while(accumulatorBits>=8){output.push(accumulator&255);accumulator>>>=8;accumulatorBits-=8}};const reset=()=>{dictionary=new Map();codeSize=bits+1;nextCode=end+1};emit(clear);if(!pixels.length){emit(end);if(accumulatorBits)output.push(accumulator&255);return new Uint8Array(output)}let prefix=pixels[0];for(let i=1;i<pixels.length;i++){const value=pixels[i],key=prefix*256+value,found=dictionary.get(key);if(found!==undefined){prefix=found;continue}emit(prefix);if(nextCode<4096){dictionary.set(key,nextCode++);if(nextCode>(1<<codeSize)&&codeSize<12)codeSize++}else{emit(clear);reset()}prefix=value}emit(prefix);emit(end);if(accumulatorBits)output.push(accumulator&255);return new Uint8Array(output)};
 text('GIF89a');word(width);word(height);push(0x80|0x70|(bits-1),0,0);for(const value of palette)push(value);push(0x21,0xff,0x0b);text('NETSCAPE2.0');push(3,1,0,0,0);
 let previous=null;const fallbackDelay=Math.max(1,Math.round(100/Math.max(1,fps)));
 for(const frame of frames){const rgba=frame.data,indexed=new Uint8Array(width*height);for(let i=0,p=0;i<indexed.length;i++,p+=4){const key=((rgba[p]>>3)<<10)|((rgba[p+1]>>3)<<5)|(rgba[p+2]>>3);indexed[i]=lookup[key]}
  let left=0,top=0,right=width-1,bottom=height-1;
  if(previous){left=width;top=height;right=-1;bottom=-1;for(let y=0;y<height;y++){const row=y*width;for(let x=0;x<width;x++){const at=row+x;if(indexed[at]!==previous[at]){if(x<left)left=x;if(x>right)right=x;if(y<top)top=y;if(y>bottom)bottom=y}}}if(right<left){left=0;top=0;right=0;bottom=0}}
  const rectWidth=right-left+1,rectHeight=bottom-top+1,rect=new Uint8Array(rectWidth*rectHeight);for(let y=0;y<rectHeight;y++)rect.set(indexed.subarray((top+y)*width+left,(top+y)*width+left+rectWidth),y*rectWidth);
  push(0x21,0xf9,4,4);word(Math.max(1,Math.round(Number(frame.delay)||fallbackDelay)));push(0,0);push(0x2c);word(left);word(top);word(rectWidth);word(rectHeight);push(0);push(bits);subBlocks(lzw(rect));previous=indexed;
 }
 push(0x3b);return new Blob([new Uint8Array(bytes)],{type:'image/gif'});
}
