// Port of coquina_flutter lib/domain/cloud_contracts.dart (Kotlin CloudContracts.kt): the seams between the app and
// Firebase. So far: AuthUser.

/** The signed-in person, as Firebase Auth reports them. */
export interface AuthUser {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoUrl: string | null;
}

export const authUser = (uid: string, email: string | null, displayName: string | null, photoUrl: string | null): AuthUser => ({
  uid,
  email,
  displayName,
  photoUrl,
});

export const authUserToString = (u: AuthUser): string =>
  `AuthUser(uid=${u.uid}, email=${u.email ?? 'null'}, displayName=${u.displayName ?? 'null'}, photoUrl=${u.photoUrl ?? 'null'})`;
