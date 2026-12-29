/**
 * Serves a chain of Dwolla transfer legs over MSW, linked the way Dwolla
 * links them (`funding-transfer` back, `funded-transfer` forward). Unknown
 * transfer ids get a 404. Returns the legs' URLs in order.
 */
import { HttpResponse, http } from 'msw'
import { server } from './msw/server'
import { DWOLLA_BASE } from './msw/handlers/dwolla'

export function serveTransferChain(
	statuses: string[],
	{
		prefix = 'leg',
		correlationId,
	}: { prefix?: string; correlationId?: string } = {},
): string[] {
	const urls = statuses.map((_, i) => `${DWOLLA_BASE}/transfers/${prefix}-${i}`)
	server.use(
		http.get(`${DWOLLA_BASE}/transfers/:id`, ({ params }) => {
			const i = urls.indexOf(`${DWOLLA_BASE}/transfers/${params.id}`)
			if (i === -1) return new HttpResponse(null, { status: 404 })
			return HttpResponse.json({
				status: statuses[i],
				...(correlationId && { correlationId }),
				_links: {
					self: { href: urls[i] },
					...(i > 0 && { 'funding-transfer': { href: urls[i - 1] } }),
					...(i < urls.length - 1 && {
						'funded-transfer': { href: urls[i + 1] },
					}),
				},
			})
		}),
	)
	return urls
}
