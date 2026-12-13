// Emit complete sentences promptly, or bounded clauses for long sentences.
// Returning a prefix keeps streaming chunks lossless and in their original order.
export function nextSpeechSegment(buffer, first = false) {
  const sentence=buffer.match(/^[\s\S]*?[.!?](?:\s|$)/)?.[0];
  if(sentence && sentence.length<=180)return sentence;
  const minimum=first?28:85,maximum=first?65:150;
  if(buffer.length<minimum)return '';
  const prefix=buffer.slice(0,maximum);
  const clause=[...prefix.matchAll(/[,;:]\s/g)].find(match=>match.index>=minimum);
  if(clause)return buffer.slice(0,clause.index+2);
  if(buffer.length<maximum)return '';
  const space=prefix.lastIndexOf(' ');
  return space>minimum/2?buffer.slice(0,space+1):'';
}
