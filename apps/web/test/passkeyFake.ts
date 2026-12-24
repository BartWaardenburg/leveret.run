/** The passkey classes of a browser. The page checks the class of each answer and reads its fields. */

const bytes = (length = 1): ArrayBuffer => new ArrayBuffer(length);

/** The answer of a sign-in or of a check with a passkey. */
export class FakeAssertion {
  constructor() {
    Object.assign(this, {
      clientDataJSON: bytes(),
      authenticatorData: bytes(),
      signature: bytes(),
      userHandle: null,
    });
  }
}

/** The answer of a new passkey. */
export class FakeAttestation {
  constructor() {
    Object.assign(this, {
      clientDataJSON: bytes(),
      attestationObject: bytes(),
      getTransports: () => ["usb"],
    });
  }
}

/** The credential with one of the two answers. */
export class FakeCredential {
  constructor(response: FakeAssertion | FakeAttestation = new FakeAssertion()) {
    Object.assign(this, {
      id: "AAEC",
      rawId: bytes(3),
      authenticatorAttachment: "platform",
      response,
    });
  }
}
