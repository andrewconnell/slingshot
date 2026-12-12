// Placeholder fetch handler: every request answers 501 until the
// Worker's routes land.
export default {
  fetch(): Response {
    return new Response('Not Implemented', { status: 501 });
  },
} satisfies ExportedHandler<Env>;
