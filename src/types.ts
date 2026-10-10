export interface Stream {
  name: string;
  url: string;
  language: string;
  type: string;
  quality: string;
  p2p: boolean;
}

export interface Event {
  id: string;
  name: string;
  sport: string;
  time: string;
  streams: Stream[];
}
