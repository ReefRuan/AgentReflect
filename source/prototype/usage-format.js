export const short=n=>n==null?"未提供":n>=1e8?(n/1e8).toFixed(2)+" 亿":n>=1e4?(n/1e4).toFixed(1)+" 万":n.toLocaleString("zh-CN");
export function size(n){
  if(n==null)return "未读取";
  const k=Math.min(4,Math.floor(Math.log2(Math.max(1,n))/10));
  return (n/1024**k).toFixed(k?2:0)+" "+["B","KiB","MiB","GiB","TiB"][k];
}
