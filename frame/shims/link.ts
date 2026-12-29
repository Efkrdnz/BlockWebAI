// The engine's link.ts opens sockets, which a page cannot. Its one helper that the runner needs:
import type { OpenProject, Peer } from '@bbmcp/contract';
export function openProjects(peers: readonly Peer[]): (OpenProject & { instance: string })[] {
	return peers.flatMap((peer) => peer.projects.map((project) => ({ ...project, instance: peer.instance })));
}
