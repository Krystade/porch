// Every outbound request (Google's token endpoint, Firestore, the push services) goes through here.
export const net = {
  fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => fetch(input, init),
};
