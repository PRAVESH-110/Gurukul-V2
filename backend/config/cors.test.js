const { createCorsOptions, isAllowedOrigin } = require('./cors');

describe('CORS origin allowlist', () => {
  const configuredOrigins = ['https://gurukul.example.com'];

  test('allows explicitly configured production origins', () => {
    expect(isAllowedOrigin('https://gurukul.example.com', configuredOrigins)).toBe(true);
  });

  test('allows deployment URLs for the Gurukul Vercel project', () => {
    expect(
      isAllowedOrigin(
        'https://gurukul-mbd98c39c-pravesh-dhakals-projects.vercel.app',
        configuredOrigins,
      ),
    ).toBe(true);
  });

  test('rejects other Vercel projects and lookalike hostnames', () => {
    expect(isAllowedOrigin('https://attacker.vercel.app', configuredOrigins)).toBe(false);
    expect(
      isAllowedOrigin(
        'https://gurukul-mbd98c39c-pravesh-dhakals-projects.vercel.app.attacker.test',
        configuredOrigins,
      ),
    ).toBe(false);
  });

  test('uses the same allowlist for CORS middleware decisions', (done) => {
    const options = createCorsOptions(configuredOrigins);
    options.origin(
      'https://gurukul-mbd98c39c-pravesh-dhakals-projects.vercel.app',
      (error, allowed) => {
        expect(error).toBeNull();
        expect(allowed).toBe(true);
        done();
      },
    );
  });
});
