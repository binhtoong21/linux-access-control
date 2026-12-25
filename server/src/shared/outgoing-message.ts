/** Something to publish with QoS 1; `signature` goes into the MQTT 5 user property of that name. */
export interface OutgoingMessage {
  topic: string;
  payload: Buffer;
  signature: string;
  retain: boolean;
}
