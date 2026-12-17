import Link from 'next/link'

export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p className="lead">That order or page does not exist. Check the link, or start again from one of these pages.</p>
      <div className="actions">
        <Link className="button" href="/">
          Go to checkout
        </Link>
        <Link className="button secondary" href="/lab">
          Open the chaos lab
        </Link>
      </div>
    </>
  )
}
