import { useAccount } from "../hooks/useAccount";

export function AddressBook() {
  const account = useAccount();
  return <div className="addressbook" />;
}
